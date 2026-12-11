/*
 * Optional native accelerators for PakViewer.
 *
 * These mirror the engine code. Pure-Python fallbacks with the
 * same semantics live in pakviewer/archive/lzss.py and pakviewer/formats/pcm.py.
 *
 * Built automatically on first use with the system C compiler (see native/__init__.py).
 */
#include <stdint.h>
#include <string.h>

/* LZSS: 8 flag bits per control byte (LSB first),
 * flag=1 -> 16-bit little-endian header: length=(h>>12)+2, distance=h&0xfff,
 * copied from an 8 KiB ring buffer; flag=0 -> literal byte.
 * Returns number of bytes written to dst. */
int lzss_decompress(const uint8_t *src, int srclen, uint8_t *dst, int dstlen) {
    uint8_t win[0x2000];
    int ip = 0, op = 0;
    uint32_t cnt = 0;
    memset(win, 0, sizeof(win));
    while (op < dstlen && ip < srclen) {
        unsigned ctrl = src[ip++];
        for (int b = 0; b < 8 && op < dstlen; b++, ctrl >>= 1) {
            if (ctrl & 1) {
                unsigned h;
                if (ip + 1 < srclen) h = src[ip] | (src[ip + 1] << 8);
                else if (ip < srclen) h = src[ip];
                else h = 0;
                ip += 2;
                unsigned len = (h >> 12) + 2;
                uint16_t s = (uint16_t)(cnt - (h & 0xfff));
                for (unsigned k = 0; k < len && op < dstlen; k++) {
                    uint8_t v = win[(uint16_t)(s + k) & 0x1fff];
                    win[cnt & 0x1fff] = v;
                    dst[op++] = v;
                    cnt++;
                }
            } else {
                if (ip >= srclen) return op;
                uint8_t v = src[ip++];
                win[cnt & 0x1fff] = v;
                dst[op++] = v;
                cnt++;
            }
        }
    }
    return op;
}

static const int STEP[89] = {
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767};
static const int IDX[16] = {-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8};

/* MusicObject::WriteDecodedAudioToBuffer: one nibble per output sample (low nibble first),
 * channel chosen by (channelCount & byteOffset) != 0 with byteOffset stepping by 2.
 * nsamples = number of int16 output samples. */
int adpcm_decode(const uint8_t *src, int srclen, int16_t *dst, int nsamples, int channels) {
    int idx[2] = {0, 0}, val[2] = {0, 0};
    int ip = 0, toggle = 0;
    uint8_t cur = 0;
    for (int i = 0; i < nsamples; i++) {
        int ch = ((channels & (i * 2)) != 0) ? 1 : 0;
        unsigned nib;
        if (!toggle) {
            if (ip >= srclen) return i;
            cur = src[ip++];
            nib = cur & 0xf;
        } else {
            nib = cur >> 4;
        }
        int d = (STEP[idx[ch]] * (((nib & 7) * 2) + 1)) >> 3;
        if (nib & 8) { val[ch] -= d; if (val[ch] < -32768) val[ch] = -32768; }
        else { val[ch] += d; if (val[ch] > 32767) val[ch] = 32767; }
        dst[i] = (int16_t)val[ch];
        idx[ch] += IDX[nib];
        if (idx[ch] < 0) idx[ch] = 0; else if (idx[ch] > 88) idx[ch] = 88;
        toggle = !toggle;
    }
    return nsamples;
}
