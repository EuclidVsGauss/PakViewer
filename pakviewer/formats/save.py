"""Save games (hazard.sav).

The file is 7 slots of ``GameState`` (316176 bytes in total):

    GameState (45168 bytes)
        char  description[30]        "%-7s %02d/%02d %02d:%02d" (place, month/day hour:minute)
        char  sceneLocationName[22]  scene the party is restored into
        i32   coordX, coordY         grid position the party spawns at
        CharacterDetails[10]         3448 bytes each
            i32 partyFlag            0 = unused, characterId+1 = in party, characterId+11 = benched
            i32 userFlags            scene user flags of the unit (as in scene.txt "user" lines)
            NumericalCharacterStats  24 x i32
            CharacterEquipment       44 x InventoryItemStruct: weapon, armor, bracer, boots,
                                     2 accessories, 28 spells, 6 sharants, 4 active (quick) slots
                                     Each item is cast to the struct named by its equipFlags category
                                     (ItemFlag::CATEGORY_MASK), as the engine does.
        u32   gold
        InventoryItemStruct[32]      76 bytes each (19 x i32)
        i32   gameFlags[2048]        gameFlags[2047] = checksum: sum of the first 45136 bytes & 0x3ff

The engine does not verify the checksum on load. Saves whose slot size differs (the copy in
hazard.pak uses 31952-byte slots from an earlier build) only get their header decoded, since
that layout is not documented in the source.
"""
from __future__ import annotations

import struct

from ..game.scene import CHARACTER_ACTS
from .registry import FormatHandler, register

SLOTS = 7
SLOT_SIZE = 45168
CHECKSUM_SPAN = 45136
ITEM_SIZE = 76
CHAR_SIZE = 3448
CHAR_NAMES = ["rick", "armi", "bar", "meil", "enlike", "aris", "sha", "dov", "varcu", "snaik"]
STAT_FIELDS = ["CurrentHp", "MaxHp", "CurrentMp", "MaxMp", "Power", "ToHit", "Guard", "Speed",
               "FireResistance", "IceResistance", "LightningResistance", "WindResistance", "LandResistance",
               "Eye", "Barrage", "PowerGrowth", "ToHitGrowth", "GuardGrowth", "SpeedGrowth",
               "Experience", "Level", "SpriteOutfitLevel", "TimeGauge", "ExpPerKill"]
ITEM_COMMON = ["quantity", "typeId", "equipFlags", "actOffset", "itemGroup"]
# Field names after the 5 common fields, per struct.
# Padding ("nothing[n]") is left out.
ITEM_FIELDS = {
    "weapon": ["currentPower", "maxPower", "toHit", "maxToHit", "resFire", "resIce", "resLightning", "resWind",
               "resLand", "numberSharants", "mp"],
    "armor": ["currentPower", "maxPower", "currentToHit", "maxToHit", "currentGuard", "maxGuard", "currentSpeed",
              "maxSpeed", "resFire", "resIce", "resLightning", "resWind", "resLand", "mp"],
    "bracer": ["currentPower", "maxPower", "currentGuard", "maxGuard", "resLand"],
    "boots": ["speed", "resFire", "resIce", "resLightning", "resWind", "resLand"],
    "accessory": ["hp", "mp", "resLand", "resLightning", "resFire", "resWind", "resIce", "power", "maxPower",
                  "guard", "maxGuard"],
    "spell": ["spellType", "spellEffect", "spellLevel", "spellExp", "spellTypeAsMpCostIndex", "actAnimationNumber",
              "experienceAwardedPerCast", "spellPower", "spellExpRequired2", "spellExpRequired3",
              "spellExpRequired4", "spellExpRequired5", "spellExpRequired6"],
    "sharant": [],
    "consumable": [f"{c}Parameter" for c in "abcdefghijklmn"],
}
# ItemFlag: equipFlags & CATEGORY_MASK picks the struct an item is cast to.
CATEGORY_MASK = 0x700
CATEGORIES = {0x000: ("consumable", "InventoryItemStruct"), 0x100: ("weapon", "InventoryItemWeapon"),
              0x200: ("armor", "InventoryItemArmor"), 0x300: ("bracer", "InventoryItemBracer"),
              0x400: ("boots", "InventoryItemBoots"), 0x500: ("accessory", "InventoryItemAccessory"),
              0x600: ("sharant", "InventoryItemSharant"), 0x700: ("spell", "InventoryItemSpell")}
ITEM_FLAG_BITS = [(0x1, "COLLECTABLE"), (0x2, "STACKABLE"), (0x4, "SELLABLE"), (0x8, "DISCARDABLE"),
                  (0x10, "CONSUMED_ON_USE"), (0x20, "SECOND_GRID"), (0x40, "QUICK_SLOT")]
NOT_EQUIPPABLE_SHIFT = 11
SPELL_TYPES = {1: "Magic", 2: "Special", 3: "Summon"}
SPELL_EFFECTS = {1: "FireDamage", 2: "IceDamage", 3: "LightningDamage", 4: "WindDamage", 5: "EarthDamage",
                 6: "HealAlly", 7: "Gloomy", 8: "Wander", 9: "CureGloomy", 10: "CureWander", 11: "HalveHp",
                 12: "CureAllEffects"}
# Struct each CharacterEquipment slot is declared
EQUIP_LAYOUT = ([("weapon", "weapon"), ("armor", "armor"), ("bracer", "bracer"), ("boots", "boots")]
                + [(f"accessory{i + 1}", "accessory") for i in range(2)]
                + [(f"spell{i + 1}", "spell") for i in range(28)]
                + [(f"sharant{i + 1}", "sharant") for i in range(6)]
                + [(f"active{i + 1}", "consumable") for i in range(4)])
ITEM_GROUPS = {1: "Gold", 2: "HP recovery", 3: "MP recovery", 4: "Status recovery", 5: "Holdable", 6: "Map"}


def _cstr(b: bytes) -> str:
    return b.split(b"\0", 1)[0].decode("latin-1")


def decode_item_flags(flags: int) -> dict:
    kind, struct_name = CATEGORIES[flags & CATEGORY_MASK]
    return {
        "category": kind,
        "struct": struct_name,
        "flags": [n for bit, n in ITEM_FLAG_BITS if flags & bit],
        "notEquippableBy": [CHAR_NAMES[i] for i in range(10) if flags & (1 << (NOT_EQUIPPABLE_SHIFT + i))],
    }


def parse_item(buf: bytes, off: int, declared: str | None, names: dict[int, dict]) -> dict | None:
    """Read one 76-byte item and cast it to the struct its ItemFlag category selects.

    ``declared`` is the struct kind of the slot it sits in (None for the inventory, which is a
    plain InventoryItemStruct array); a mismatch is reported but the flag category wins.
    """
    vals = struct.unpack_from("<19i", buf, off)
    if vals[0] == 0 and vals[1] == 0:
        return None
    it = dict(zip(ITEM_COMMON, vals[:5]))
    info = decode_item_flags(it["equipFlags"])
    it.update(info)
    kind = info["category"]
    names_ = ITEM_FIELDS[kind]
    it["structFields"] = dict(zip(names_, vals[5:5 + len(names_)]))
    it["padding"] = list(vals[5 + len(names_):])
    it["fields"] = {k: v for k, v in it["structFields"].items() if v}
    if kind == "spell":
        it["spellTypeName"] = SPELL_TYPES.get(it["structFields"]["spellType"])
        it["spellEffectName"] = SPELL_EFFECTS.get(it["structFields"]["spellEffect"])
    if declared and declared != kind:
        it["slotStruct"] = CATEGORIES[[k for k, v in CATEGORIES.items() if v[0] == declared][0]][1]
    ref = names.get(it["typeId"])
    it["name"] = ref["name"] if ref else f"item {it['typeId']}"
    it["description"] = ref["description"] if ref else ""
    it["group"] = ITEM_GROUPS.get(it["itemGroup"], str(it["itemGroup"]))
    return it


def parse_slot(buf: bytes, names: dict[int, dict]) -> dict:
    stored = struct.unpack_from("<i", buf, SLOT_SIZE - 4)[0]
    computed = sum(buf[:CHECKSUM_SPAN]) & 0x3FF
    desc = _cstr(buf[:30])
    slot = {
        "description": desc, "empty": desc in ("", "EMPTY") and not any(buf[30:60]),
        "scene": _cstr(buf[30:52]), "x": struct.unpack_from("<i", buf, 52)[0], "y": struct.unpack_from("<i", buf, 56)[0],
        "checksum": {"stored": stored, "computed": computed, "ok": stored == computed},
    }
    chars = []
    for c in range(10):
        o = 60 + c * CHAR_SIZE
        pf, uflags = struct.unpack_from("<ii", buf, o)
        if pf == 0:
            break
        cid = pf - (1 if pf < 11 else 11)
        stats = dict(zip(STAT_FIELDS, struct.unpack_from("<24i", buf, o + 8)))
        name = CHAR_NAMES[cid] if 0 <= cid < 10 else f"#{cid}"
        outfit = max(0, min(3, stats["SpriteOutfitLevel"]))
        acts = CHARACTER_ACTS.get(name)
        equip = {}
        eo = o + 8 + 96
        for i, (slot_name, kind) in enumerate(EQUIP_LAYOUT):
            it = parse_item(buf, eo + i * ITEM_SIZE, kind, names)
            if it:
                equip[slot_name] = it
        chars.append({
            "partyFlag": pf, "characterId": cid, "name": name, "inParty": pf < 11, "userFlags": f"{uflags & 0xFFFFFFFF:x}",
            "stats": stats, "equipment": equip,
            "townAct": acts[outfit * 2 + 1] + ".act" if acts else None,
            "battleAct": acts[outfit * 2] + ".act" if acts else None,
        })
    slot["characters"] = chars
    base = 60 + 10 * CHAR_SIZE
    slot["gold"] = struct.unpack_from("<I", buf, base)[0]
    inv = []
    for i in range(32):
        it = parse_item(buf, base + 4 + i * ITEM_SIZE, None, names)
        if it:
            it["slot"] = i
            inv.append(it)
    slot["inventory"] = inv
    flags = struct.unpack_from("<2048i", buf, SLOT_SIZE - 8192)
    slot["flags"] = {str(i): v for i, v in enumerate(flags[:2047]) if v}
    return slot


def parse_save(data: bytes, names: dict[int, dict]) -> dict:
    if len(data) == SLOTS * SLOT_SIZE:
        return {"format": "GameState (45168-byte slots)", "documented": True, "slotSize": SLOT_SIZE,
                "slots": [parse_slot(data[i * SLOT_SIZE:(i + 1) * SLOT_SIZE], names) for i in range(SLOTS)]}
    # Unknown build: headers share the documented offsets; checksum covers all but the last 32 bytes.
    size = len(data) // SLOTS if len(data) % SLOTS == 0 else 0
    slots = []
    for i in range(SLOTS if size else 0):
        b = data[i * size:(i + 1) * size]
        stored = struct.unpack_from("<i", b, size - 4)[0]
        computed = sum(b[:size - 32]) & 0x3FF
        slots.append({"description": _cstr(b[:30]), "scene": _cstr(b[30:52]),
                      "x": struct.unpack_from("<i", b, 52)[0], "y": struct.unpack_from("<i", b, 56)[0],
                      "empty": _cstr(b[:30]) in ("", "EMPTY"),
                      "checksum": {"stored": stored, "computed": computed, "ok": stored == computed},
                      "partial": True})
    return {"format": f"unknown layout ({size}-byte slots)" if size else "unknown layout",
            "documented": False, "slotSize": size, "slots": slots}


@register
class SavHandler(FormatHandler):
    exts = ("sav",)
    viewer = "save"
    label = "Save game"

    def parse(self, data, name, ctx):
        save = parse_save(data, ctx.item_table())
        for s in save["slots"]:
            s["sceneExists"] = s["scene"] in ctx.scenes()
            if s.get("flags") is not None:
                s["flagsTested"] = {f: ctx.flag_users(int(f)) for f in s["flags"]}
        return {"save": save}
