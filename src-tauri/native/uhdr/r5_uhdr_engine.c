/* Freestanding pure-C ISO 21496-1 + Ultra HDR Gain Map engine for Sony A7R V.
 * Zero external library dependencies (no libjpeg, no libm, no stdio).
 * Supports:
 *  - Sony ARW2 compressed (32767), Uncompressed 14-bit (1), and Lossless tiled LJ92 SOF3 (7)
 *  - 1/8-scale DC-only streaming baseline JPEG decoder (all subsamplings, DRI/RST, aspect ratios)
 *  - 8x8 DCT baseline grayscale JPEG encoder with ISO 21496-1 APP2 + Ultra HDR XMP
 *  - Lossless streaming MPF + ISO 21496-1 + GContainer XMP splicer preserving Sony's MPF preview
 * Peak RAM < 4 MiB even on 61MP (9504x6336) ARW+JPG pairs. */
#include "r5_uhdr_engine.h"
#if defined(_MSC_VER) && !defined(__clang__)
#define __builtin_expect(expr, hint) (expr)
#define __attribute__(attr)
#endif

/* ---------------- Freestanding helpers ---------------- */
static void u_zero(void *dst, size_t n) {
 uint8_t *p = (uint8_t *)dst;
 for (size_t i = 0; i < n; i++) p[i] = 0;
}
static void u_copy(void *dst, const void *src, size_t n) {
 uint8_t *d = (uint8_t *)dst;
 const uint8_t *s = (const uint8_t *)src;
 for (size_t i = 0; i < n; i++) d[i] = s[i];
}
static int u_eq(const void *a, const void *b, size_t n) {
 const uint8_t *x = (const uint8_t *)a, *y = (const uint8_t *)b;
 for (size_t i = 0; i < n; i++) if (x[i] != y[i]) return 0;
 return 1;
}
static uint16_t rd16le(const uint8_t *p) { return (uint16_t)(p[0] | ((uint16_t)p[1] << 8)); }
static uint32_t rd32le(const uint8_t *p) {
 return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static uint16_t rd16be(const uint8_t *p) { return (uint16_t)(((uint16_t)p[0] << 8) | p[1]); }
static uint32_t rd32be(const uint8_t *p) {
 return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3];
}
static void wr16be(uint8_t *p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }
static void wr32be(uint8_t *p, uint32_t v) {
 p[0] = (uint8_t)(v >> 24); p[1] = (uint8_t)(v >> 16);
 p[2] = (uint8_t)(v >> 8);  p[3] = (uint8_t)v;
}
static int u_alive(const r5_uhdr_io *io) { return !io->alive || io->alive(io->ctx); }

static float fast_log2f(float x) {
 if (x <= 0.0f) return -30.0f;
 union { float f; uint32_t u; } v;
 v.f = x;
 int exp = (int)((v.u >> 23) & 0xffu) - 127;
 v.u = (v.u & 0x007fffffu) | 0x3f800000u; /* m in [1, 2) */
 float t = (v.f - 1.0f) / (v.f + 1.0f);
 float t2 = t * t;
 /* 2/ln(2) * (t + t^3/3 + t^5/5 + t^7/7) -> < 1e-5 error over [1, 2) */
 float poly = t * (2.88539008f + t2 * (0.96179669f + t2 * (0.57707802f + t2 * 0.41219858f)));
 return (float)exp + poly;
}
static float fast_sqrtf(float x) {
 if (x <= 0.0f) return 0.0f;
 union { float f; uint32_t u; } v;
 v.f = x;
 v.u = (v.u >> 1) + 0x1fc00000u;
 float y = v.f;
 for (int i = 0; i < 4; i++) y = 0.5f * (y + x / y);
 return y;
}
static int clamp_i(int v, int lo, int hi) { return v < lo ? lo : v > hi ? hi : v; }

/* Exact sRGB -> linear luminance table scaled by 32768 */
static const uint16_t srgb_q15[256] = {
     0,   10,   20,   30,   40,   50,   60,   70,   80,   90,   99,  110,  120,  132,  144,  157,
   170,  184,  198,  213,  229,  246,  263,  281,  299,  319,  338,  359,  381,  403,  425,  449,
   473,  498,  524,  551,  578,  606,  635,  665,  695,  727,  759,  792,  825,  860,  895,  931,
   969, 1006, 1045, 1085, 1125, 1167, 1209, 1252, 1296, 1341, 1386, 1433, 1481, 1529, 1578, 1629,
  1680, 1732, 1785, 1839, 1894, 1950, 2007, 2065, 2123, 2183, 2244, 2306, 2368, 2432, 2496, 2562,
  2629, 2696, 2765, 2834, 2905, 2977, 3049, 3123, 3198, 3273, 3350, 3428, 3507, 3587, 3668, 3750,
  3833, 3917, 4002, 4089, 4176, 4264, 4354, 4444, 4536, 4629, 4723, 4818, 4914, 5011, 5109, 5209,
  5309, 5411, 5514, 5618, 5723, 5829, 5936, 6045, 6155, 6265, 6377, 6490, 6605, 6720, 6837, 6954,
  7073, 7193, 7315, 7437, 7561, 7686, 7812, 7939, 8068, 8197, 8328, 8460, 8593, 8728, 8864, 9001,
  9139, 9278, 9419, 9561, 9704, 9848, 9994,10141,10289,10438,10589,10741,10894,11048,11204,11361,
 11519,11679,11839,12001,12165,12329,12495,12663,12831,13001,13172,13344,13518,13693,13870,14047,
 14226,14407,14588,14771,14956,15141,15328,15517,15706,15897,16090,16284,16479,16675,16873,17072,
 17273,17474,17678,17882,18088,18296,18504,18715,18926,19139,19353,19569,19786,20005,20225,20446,
 20669,20893,21118,21345,21574,21803,22035,22267,22501,22737,22974,23212,23452,23693,23936,24180,
 24425,24672,24921,25171,25422,25675,25929,26185,26442,26701,26961,27223,27486,27750,28016,28284,
 28553,28823,29095,29369,29644,29920,30198,30478,30759,31041,31325,31611,31898,32186,32476,32768
};

/* ---------------- Buffered I/O helper ---------------- */
#define BR_CAP 65536u
typedef struct {
 const r5_uhdr_io *io;
 uint64_t handle;
 uint8_t *buf;
 uint32_t pos, len;
 uint64_t file_pos;
 int eof, err;
} breader;

static int br_seek(breader *r, uint64_t off) {
 if (r->io->seek(r->io->ctx, r->handle, (int64_t)off)) { r->err = 1; return -1; }
 r->pos = r->len = 0; r->file_pos = off; r->eof = 0; return 0;
}
static int br_fill(breader *r) {
 if (r->eof || r->err) return 0;
 uint64_t got = 0;
 if (r->io->read(r->io->ctx, r->handle, r->buf, BR_CAP, &got)) { r->err = 1; return 0; }
 r->pos = 0; r->len = (uint32_t)got; r->file_pos += got;
 if (!got) r->eof = 1;
 return (int)got;
}
static int br_getc(breader *r) {
 if (r->pos < r->len) return r->buf[r->pos++];
 if (br_fill(r) <= 0) return -1;
 return r->buf[r->pos++];
}
static int br_read_exact(breader *r, uint8_t *dst, uint32_t n) {
 uint32_t done = 0;
 while (done < n) {
  if (r->pos < r->len) {
   uint32_t avail = r->len - r->pos;
   uint32_t k = (n - done < avail) ? (n - done) : avail;
   u_copy(dst + done, r->buf + r->pos, k);
   r->pos += k; done += k;
  } else if (br_fill(r) <= 0) {
   return -1;
  }
 }
 return 0;
}
static int br_skip(breader *r, uint32_t n) {
 uint32_t avail = r->len - r->pos;
 if (n <= avail) { r->pos += n; return 0; }
 uint64_t cur = r->file_pos - avail;
 return br_seek(r, cur + n);
}
static int io_read_at(const r5_uhdr_io *io, uint64_t h, uint64_t off, void *dst, uint32_t n) {
 if (io->seek(io->ctx, h, (int64_t)off)) return -1;
 uint32_t done = 0;
 while (done < n) {
  uint64_t got = 0;
  if (io->read(io->ctx, h, (uint8_t *)dst + done, n - done, &got) || !got) return -1;
  done += (uint32_t)got;
 }
 return 0;
}
static int io_write_all(const r5_uhdr_io *io, uint64_t h, const void *src, uint32_t n) {
 uint32_t done = 0;
 while (done < n) {
  uint32_t k = n - done;
  if (k > 65536u) k = 65536u;
  if (io->write(io->ctx, h, (const uint8_t *)src + done, k)) return -1;
  done += k;
 }
 return 0;
}

/* ---------------- Huffman decoder (fast 10-bit table + slow path) ---------------- */
#define HUFF_FAST_BITS 10u
#define HUFF_FAST_SIZE (1u << HUFF_FAST_BITS)

typedef struct {
 uint16_t fast[HUFF_FAST_SIZE]; /* (len << 8) | sym, 0 if > 10 bits */
 int32_t  maxcode[17];
 int32_t  valoffset[17];
 uint8_t  vals[256];
 uint8_t  valid;
} huff_dec;

static int huff_build(huff_dec *h, const uint8_t counts[16], const uint8_t *vals, uint32_t nvals) {
 u_zero(h, sizeof(*h));
 if (nvals > 256u) return -1;
 u_copy(h->vals, vals, nvals);
 uint32_t code = 0, k = 0;
 for (uint32_t bits = 1; bits <= 16; bits++) {
  if (counts[bits - 1] == 0) {
   h->maxcode[bits] = -1;
  } else {
   h->valoffset[bits] = (int32_t)k - (int32_t)code;
   for (uint32_t i = 0; i < counts[bits - 1]; i++) {
    if (k >= nvals || code >= (1u << bits)) return -1;
    uint8_t sym = vals[k];
    if (bits <= HUFF_FAST_BITS) {
     uint32_t shift = HUFF_FAST_BITS - bits;
     uint32_t base = code << shift;
     uint32_t fill = 1u << shift;
     uint16_t entry = (uint16_t)((bits << 8) | sym);
     for (uint32_t j = 0; j < fill; j++) h->fast[base + j] = entry;
    }
    code++; k++;
   }
   h->maxcode[bits] = (int32_t)code - 1;
  }
  code <<= 1;
 }
 h->valid = 1;
 return 0;
}

/* Bitstream reader for JPEG entropy-coded segment (64-bit buffer, works on breader or memory slice) */
typedef struct {
 breader *br;
 const uint8_t *mem;
 uint32_t mem_pos, mem_len;
 uint64_t bbuf;
 int bcnt;
 int hit_marker;
} jbits;

static void jb_fill(jbits *jb) {
 uint64_t bbuf = jb->bbuf;
 int bcnt = jb->bcnt;
 if (jb->br) {
  breader *r = jb->br;
  if (!jb->hit_marker && bcnt <= 32 && r->pos + 4u <= r->len) {
   uint32_t w = rd32be(r->buf + r->pos);
   if (__builtin_expect((((~w) - 0x01010101u) & w & 0x80808080u) == 0u, 1)) {
    bbuf |= (uint64_t)w << (32 - bcnt);
    bcnt += 32;
    r->pos += 4u;
    jb->bbuf=bbuf; jb->bcnt=bcnt; return;
   }
  }
  while (bcnt <= 56) {
   int c;
   if (jb->hit_marker) { c = 0; }
   else if (r->pos < r->len) { c = r->buf[r->pos++]; }
   else { c = (br_fill(r) > 0) ? r->buf[r->pos++] : -1; }
   if (c < 0) { jb->hit_marker = 1; c = 0; }
   else if (__builtin_expect(c == 0xff, 0)) {
    int c2;
    do {
     c2 = (r->pos < r->len) ? r->buf[r->pos++] : ((br_fill(r) > 0) ? r->buf[r->pos++] : -1);
    } while (c2 == 0xff);
    if (c2 != 0x00) {
     jb->hit_marker = (c2 < 0) ? 0xd9 : c2;
     c = 0;
    }
   }
   bbuf |= (uint64_t)(uint32_t)c << (56 - bcnt);
   bcnt += 8;
  }
 } else {
  const uint8_t *m = jb->mem;
  uint32_t mp = jb->mem_pos, ml = jb->mem_len;
  if (!jb->hit_marker && bcnt <= 32 && mp + 4u <= ml) {
   uint32_t w = rd32be(m + mp);
   if (__builtin_expect((((~w) - 0x01010101u) & w & 0x80808080u) == 0u, 1)) {
    bbuf |= (uint64_t)w << (32 - bcnt);
    bcnt += 32;
    mp += 4u;
    jb->mem_pos=mp; jb->bbuf=bbuf; jb->bcnt=bcnt; return;
   }
  }
  while (bcnt <= 56) {
   int c;
   if (jb->hit_marker) { c = 0; }
   else if (mp < ml) { c = m[mp++]; }
   else { jb->hit_marker = 1; c = 0; }
   if (__builtin_expect(c == 0xff, 0)) {
    int c2;
    do { c2 = (mp < ml) ? m[mp++] : -1; } while (c2 == 0xff);
    if (c2 != 0x00) {
     jb->hit_marker = (c2 < 0) ? 0xd9 : c2;
     c = 0;
    }
   }
   bbuf |= (uint64_t)(uint32_t)c << (56 - bcnt);
   bcnt += 8;
  }
  jb->mem_pos = mp;
 }
 jb->bbuf = bbuf;
 jb->bcnt = bcnt;
}
static inline __attribute__((always_inline)) uint32_t jb_getbits(jbits *jb, int n) {
 if (!n) return 0;
 if (jb->bcnt < n) jb_fill(jb);
 uint32_t v = (uint32_t)(jb->bbuf >> (64 - n));
 jb->bbuf <<= n;
 jb->bcnt -= n;
 return v;
}
static inline __attribute__((always_inline)) int jb_extend(uint32_t v, int bits) {
 if (!bits) return 0;
 if (bits == 16) return 32768; /* JPEG lossless ssss=16 special case */
 uint32_t vt = 1u << (bits - 1);
 return (v < vt) ? (int)v + (int)((~0u << bits) + 1u) : (int)v;
}
static __attribute__((noinline)) int jb_decode_huff_slow(jbits *jb, const huff_dec *h) {
 int32_t code = (int32_t)(jb->bbuf >> (64u - HUFF_FAST_BITS));
 jb->bbuf <<= HUFF_FAST_BITS;
 jb->bcnt -= (int)HUFF_FAST_BITS;
 for (uint32_t bits = HUFF_FAST_BITS + 1u; bits <= 16u; bits++) {
  if (jb->bcnt < 1) jb_fill(jb);
  code = (code << 1) | (int32_t)(jb->bbuf >> 63);
  jb->bbuf <<= 1; jb->bcnt -= 1;
  if (code <= h->maxcode[bits]) {
   int idx = code + h->valoffset[bits];
   if (idx < 0 || idx >= 256) return -1;
   return h->vals[idx];
  }
 }
 return -1;
}
static inline __attribute__((always_inline)) int jb_decode_huff(jbits *jb, const huff_dec *h) {
 if (jb->bcnt < 16) jb_fill(jb);
 uint16_t fast = h->fast[jb->bbuf >> (64u - HUFF_FAST_BITS)];
 if (__builtin_expect(fast != 0, 1)) {
  int bits = fast >> 8;
  jb->bbuf <<= bits;
  jb->bcnt -= bits;
  return fast & 0xffu;
 }
 return jb_decode_huff_slow(jb, h);
}

/* Fast AC skips consume code and value together. The DC decoder still
 * sees the exact original coefficient stream, including restart markers. */
static inline int skip_ac(jbits *j,const huff_dec *h){
 for(int k=1;k<64;){
  if(j->bcnt<26)jb_fill(j);
  unsigned f=h->fast[j->bbuf>>(64u-HUFF_FAST_BITS)];
  int rs;
  if(f){
   rs=f&255;
   unsigned n=(f>>8)+(rs&15);
   j->bbuf<<=n;j->bcnt-=n;
  }else{
   rs=jb_decode_huff_slow(j,h);
   if(rs<0)return -1;
   (void)jb_getbits(j,rs&15);
  }
  if(!(rs&15)&&rs!=240)break;
  k+=1+(rs>>4);
 }
 return 0;
}
/* For Bayer LJ92 only, combine short magnitude codes with their payload
 * into the existing 10-bit table. Tag bit 15, total length, biased delta.
 * Long codes still use the original Huffman decoder. */
static void prep_diff(huff_dec *h){
 for(unsigned i=0;i<HUFF_FAST_SIZE;i++){
  unsigned v=h->fast[i],s=v&255,n=(v>>8)+s;
  if(!v||n>HUFF_FAST_BITS)continue;
  unsigned bits=(i>>(HUFF_FAST_BITS-n))&((1u<<s)-1);
  h->fast[i]=(uint16_t)(0x8000u|(n<<11)|(1024+jb_extend(bits,s)));
 }
}
static inline __attribute__((always_inline)) int next_diff(jbits *j,const huff_dec *h){
 if(j->bcnt<32)jb_fill(j);
 unsigned f=h->fast[j->bbuf>>(64u-HUFF_FAST_BITS)];
 if(f&0x8000u){
  int n=(f>>11)&15;
  j->bbuf<<=n;j->bcnt-=n;
  return (int)(f&2047)-1024;
 }
 int s=jb_decode_huff(j,h);
 if((unsigned)s>16u)return -65536;
 return s==16?32768:jb_extend(jb_getbits(j,s),s);
}

/* ---------------- 1/8-scale DC-only Baseline JPEG Decoder ---------------- */
typedef struct {
 uint8_t id, h, v, qt, dc_tbl, ac_tbl;
} jpg_comp;

static int decode_jpg_dc8(const r5_uhdr_io *io, const char *path,
                          float **y_sdr_out, uint32_t *jpg_w_out, uint32_t *jpg_h_out,
                          uint32_t *gm_w_out, uint32_t *gm_h_out) {
 uint64_t h = 0;
 if (io->open_ro(io->ctx, path, &h)) return R5_UHDR_ERR_IO;
 uint8_t *rbuf = (uint8_t *)io->alloc(io->ctx, BR_CAP);
 if (!rbuf) { io->close(io->ctx, h); return R5_UHDR_ERR_NOMEM; }

 breader br = { io, h, rbuf, 0, 0, 0, 0, 0 };
 uint8_t soi[2];
 int rc = R5_UHDR_ERR_FORMAT;
 uint16_t qdc[4] = {16, 16, 16, 16};
 huff_dec *h_dc = (huff_dec *)io->alloc(io->ctx, 4 * sizeof(huff_dec));
 huff_dec *h_ac = (huff_dec *)io->alloc(io->ctx, 4 * sizeof(huff_dec));
 float *y_sdr = 0;
 uint8_t *dc_y = 0, *dc_cb = 0, *dc_cr = 0;
 if (!h_dc || !h_ac) { rc = R5_UHDR_ERR_NOMEM; goto cleanup; }
 u_zero(h_dc, 4 * sizeof(huff_dec));
 u_zero(h_ac, 4 * sizeof(huff_dec));

 if (br_read_exact(&br, soi, 2) || soi[0] != 0xff || soi[1] != 0xd8) goto cleanup;

 uint32_t img_w = 0, img_h = 0, ncomp = 0, dri = 0;
 jpg_comp comps[4]; u_zero(comps, sizeof(comps));
 int found_sos = 0;

 while (!found_sos) {
  if (!u_alive(io)) { rc = R5_UHDR_CANCELED; goto cleanup; }
  int c = br_getc(&br);
  if (c < 0) goto cleanup;
  if (c != 0xff) continue;
  do { c = br_getc(&br); } while (c == 0xff);
  if (c < 0 || c == 0xd9) goto cleanup;
  if (c == 0x00 || (c >= 0xd0 && c <= 0xd8)) continue;
  uint8_t lb[2];
  if (br_read_exact(&br, lb, 2)) goto cleanup;
  uint32_t seglen = rd16be(lb);
  if (seglen < 2u) goto cleanup;
  uint32_t pay = seglen - 2u;

  if (c == 0xdb) { /* DQT */
   uint32_t rem = pay;
   while (rem > 0) {
    int pq = br_getc(&br);
    if (pq < 0) goto cleanup;
    rem--;
    uint32_t prec = (uint32_t)(pq >> 4), tid = (uint32_t)(pq & 15);
    uint32_t tb = prec ? 128u : 64u;
    if (tid > 3u || rem < tb) goto cleanup;
    uint8_t q0b[2];
    if (br_read_exact(&br, q0b, prec ? 2u : 1u)) goto cleanup;
    qdc[tid] = prec ? rd16be(q0b) : q0b[0];
    if (br_skip(&br, tb - (prec ? 2u : 1u))) goto cleanup;
    rem -= tb;
   }
  } else if (c == 0xc4) { /* DHT */
   uint32_t rem = pay;
   while (rem > 0) {
    int tc = br_getc(&br);
    if (tc < 0 || rem < 17u) goto cleanup;
    rem--;
    uint32_t cls = (uint32_t)(tc >> 4), tid = (uint32_t)(tc & 15);
    if (cls > 1u || tid > 3u) goto cleanup;
    uint8_t counts[16];
    if (br_read_exact(&br, counts, 16)) goto cleanup;
    rem -= 16u;
    uint32_t nv = 0;
    for (int i = 0; i < 16; i++) nv += counts[i];
    if (nv > 256u || rem < nv) goto cleanup;
    uint8_t vals[256];
    if (nv && br_read_exact(&br, vals, nv)) goto cleanup;
    rem -= nv;
    if (huff_build(cls ? &h_ac[tid] : &h_dc[tid], counts, vals, nv)) goto cleanup;
   }
  } else if (c == 0xc0 || c == 0xc1) { /* SOF0 / SOF1 */
   if (pay < 6u) goto cleanup;
   uint8_t hdr[6];
   if (br_read_exact(&br, hdr, 6)) goto cleanup;
   if (hdr[0] != 8u) goto cleanup;
   img_h = rd16be(hdr + 1);
   img_w = rd16be(hdr + 3);
   ncomp = hdr[5];
   if (!img_w || !img_h || (ncomp != 1u && ncomp != 3u) || pay != 6u + ncomp * 3u) goto cleanup;
   for (uint32_t i = 0; i < ncomp; i++) {
    uint8_t cb[3];
    if (br_read_exact(&br, cb, 3)) goto cleanup;
    comps[i].id = cb[0];
    comps[i].h = cb[1] >> 4;
    comps[i].v = cb[1] & 15u;
    comps[i].qt = cb[2];
    if (!comps[i].h || comps[i].h > 2u || !comps[i].v || comps[i].v > 2u || comps[i].qt > 3u)
     goto cleanup;
   }
  } else if (c == 0xdd) { /* DRI */
   if (pay != 2u) goto cleanup;
   uint8_t db[2];
   if (br_read_exact(&br, db, 2)) goto cleanup;
   dri = rd16be(db);
  } else if (c == 0xda) { /* SOS */
   if (!img_w || !ncomp || pay < 1u) goto cleanup;
   int ns = br_getc(&br);
   if (ns != (int)ncomp || pay != 4u + (uint32_t)ns * 2u) goto cleanup;
   for (uint32_t i = 0; i < ncomp; i++) {
    uint8_t sb[2];
    if (br_read_exact(&br, sb, 2)) goto cleanup;
    uint32_t ci = 0;
    for (ci = 0; ci < ncomp; ci++) if (comps[ci].id == sb[0]) break;
    if (ci >= ncomp) goto cleanup;
    comps[ci].dc_tbl = sb[1] >> 4;
    comps[ci].ac_tbl = sb[1] & 15u;
    if (comps[ci].dc_tbl > 3u || comps[ci].ac_tbl > 3u ||
        !h_dc[comps[ci].dc_tbl].valid || !h_ac[comps[ci].ac_tbl].valid) goto cleanup;
   }
   uint8_t tail[3];
   if (br_read_exact(&br, tail, 3)) goto cleanup;
   if (tail[0] != 0u || tail[1] != 63u || tail[2] != 0u) goto cleanup; /* baseline sequential only */
   found_sos = 1;
  } else {
   if (br_skip(&br, pay)) goto cleanup;
  }
 }

 uint32_t hmax = comps[0].h, vmax = comps[0].v;
 for (uint32_t i = 1; i < ncomp; i++) {
  if (comps[i].h > hmax) hmax = comps[i].h;
  if (comps[i].v > vmax) vmax = comps[i].v;
 }
 /* Support standard 4:4:4 (1x1), 4:2:2 (2x1), 4:4:0 (1x2), 4:2:0 (2x2) where Y has hmax x vmax */
 if (comps[0].h != hmax || comps[0].v != vmax) goto cleanup;
 for (uint32_t i = 1; i < ncomp; i++) {
  if (comps[i].h != 1u || comps[i].v != 1u) goto cleanup;
 }

 uint32_t mcu_w = hmax * 8u, mcu_h = vmax * 8u;
 uint32_t mcus_x = (img_w + mcu_w - 1u) / mcu_w;
 uint32_t mcus_y = (img_h + mcu_h - 1u) / mcu_h;
 uint32_t dc_w = (img_w + 7u) / 8u;
 uint32_t dc_h = (img_h + 7u) / 8u;
 uint32_t ds = (dc_w > 700u || dc_h > 700u) ? 2u : 1u;
 uint32_t gw = (dc_w + ds - 1u) / ds;
 uint32_t gh = (dc_h + ds - 1u) / ds;
 if (!gw || !gh || gw > 800u || gh > 800u) goto cleanup;

 /* Row buffers for 1 MCU row of DC values (at most 2 block rows of width dc_w) */
 uint32_t row_cap = mcus_x * hmax;
 dc_y = (uint8_t *)io->alloc(io->ctx, (size_t)row_cap * vmax);
 dc_cb = (uint8_t *)io->alloc(io->ctx, mcus_x);
 dc_cr = (uint8_t *)io->alloc(io->ctx, mcus_x);
 y_sdr = (float *)io->alloc(io->ctx, (size_t)gw * gh * sizeof(float));
 if (!dc_y || !dc_cb || !dc_cr || !y_sdr) { rc = R5_UHDR_ERR_NOMEM; goto cleanup; }
 u_zero(y_sdr, (size_t)gw * gh * sizeof(float));

 jbits jb; u_zero(&jb, sizeof(jb)); jb.br = &br;
 int32_t pred[3] = {0, 0, 0};
 uint32_t mcu_idx = 0;

 for (uint32_t my = 0; my < mcus_y; my++) {
  if ((my & 15u) == 0u && !u_alive(io)) { rc = R5_UHDR_CANCELED; goto cleanup; }
  for (uint32_t mx = 0; mx < mcus_x; mx++) {
   if (dri && mcu_idx && (mcu_idx % dri) == 0u) {
    /* Sync to RSTn marker */
    jb.bbuf = 0; jb.bcnt = 0;
    if (jb.hit_marker >= 0xd0 && jb.hit_marker <= 0xd7) jb.hit_marker = 0;
    else {
     while (!jb.hit_marker) {
      int b = br_getc(&br);
      if (b < 0) { jb.hit_marker = 0xd9; break; }
      if (b == 0xff) {
       do { b = br_getc(&br); } while (b == 0xff);
       if (b >= 0xd0 && b <= 0xd7) break;
       if (b == 0xd9 || b < 0) { jb.hit_marker = 0xd9; break; }
      }
     }
     if (jb.hit_marker >= 0xd0 && jb.hit_marker <= 0xd7) jb.hit_marker = 0;
    }
    pred[0] = pred[1] = pred[2] = 0;
   }
   /* Decode Y blocks (hmax * vmax) */
   const huff_dec *ydc = &h_dc[comps[0].dc_tbl];
   const huff_dec *yac = &h_ac[comps[0].ac_tbl];
   uint16_t yq = qdc[comps[0].qt];
   for (uint32_t bv = 0; bv < vmax; bv++) {
    for (uint32_t bh = 0; bh < hmax; bh++) {
     int s = jb_decode_huff(&jb, ydc);
     if (s < 0 || s > 11) goto cleanup;
     int diff = jb_extend(jb_getbits(&jb, s), s);
     pred[0] += diff;
     int val = 128 + ((pred[0] * (int)yq) >> 3);
     dc_y[bv * row_cap + mx * hmax + bh] = (uint8_t)clamp_i(val, 0, 255);
     /* Skip 63 AC coefficients */
     if (skip_ac(&jb, yac)) goto cleanup;
    }
   }
   /* Decode Cb & Cr blocks */
   for (uint32_t ci = 1; ci < ncomp; ci++) {
    const huff_dec *cdc = &h_dc[comps[ci].dc_tbl];
    const huff_dec *cac = &h_ac[comps[ci].ac_tbl];
    uint16_t cq = qdc[comps[ci].qt];
    int s = jb_decode_huff(&jb, cdc);
    if (s < 0 || s > 11) goto cleanup;
    int diff = jb_extend(jb_getbits(&jb, s), s);
    pred[ci] += diff;
    int val = 128 + ((pred[ci] * (int)cq) >> 3);
    uint8_t cl = (uint8_t)clamp_i(val, 0, 255);
    if (ci == 1u) dc_cb[mx] = cl; else dc_cr[mx] = cl;
    if (skip_ac(&jb, cac)) goto cleanup;
   }
   mcu_idx++;
  }
  /* Convert this MCU row of DC samples to linear Y_sdr (with optional 2x2 downsample) */
  for (uint32_t bv = 0; bv < vmax; bv++) {
   uint32_t dy = my * vmax + bv;
   if (dy >= dc_h) break;
   uint32_t gy = dy / ds;
   float *out_row = y_sdr + (size_t)gy * gw;
   float wt = 1.0f / (float)(ds * ds);
   for (uint32_t dx = 0; dx < dc_w; dx++) {
    int Y = dc_y[bv * row_cap + dx];
    int R, G, B;
    if (ncomp == 3u) {
     uint32_t mx = dx / hmax;
     int cb = (int)dc_cb[mx] - 128;
     int cr = (int)dc_cr[mx] - 128;
     R = clamp_i(Y + ((91881 * cr) >> 16), 0, 255);
     G = clamp_i(Y - ((22554 * cb + 46802 * cr) >> 16), 0, 255);
     B = clamp_i(Y + ((116130 * cb) >> 16), 0, 255);
    } else {
     R = G = B = Y;
    }
    float lin = (0.2126f * (float)srgb_q15[R] +
                 0.7152f * (float)srgb_q15[G] +
                 0.0722f * (float)srgb_q15[B]) * (1.0f / 32768.0f);
    out_row[dx / ds] += lin * wt;
   }
  }
 }

 /* Fix edge weighting if ds == 2 and dc_w or dc_h is odd */
 if (ds == 2u) {
  if (dc_w & 1u) {
   for (uint32_t gy = 0; gy < gh; gy++) y_sdr[(size_t)gy * gw + (gw - 1u)] *= 2.0f;
  }
  if (dc_h & 1u) {
   for (uint32_t gx = 0; gx < gw; gx++) y_sdr[(size_t)(gh - 1u) * gw + gx] *= 2.0f;
  }
 }

 *y_sdr_out = y_sdr; y_sdr = 0;
 *jpg_w_out = img_w; *jpg_h_out = img_h;
 *gm_w_out = gw; *gm_h_out = gh;
 rc = R5_UHDR_OK;

cleanup:
 if (y_sdr) io->free(io->ctx, y_sdr);
 if (dc_y) io->free(io->ctx, dc_y);
 if (dc_cb) io->free(io->ctx, dc_cb);
 if (dc_cr) io->free(io->ctx, dc_cr);
 if (h_dc) io->free(io->ctx, h_dc);
 if (h_ac) io->free(io->ctx, h_ac);
 io->free(io->ctx, rbuf);
 io->close(io->ctx, h);
 return rc;
}

/* ---------------- Sony ARW Multi-Format 14-Bit RAW Decoder ---------------- */
typedef struct {
 uint32_t raw_w, raw_h;
 uint32_t crop_x, crop_y, crop_w, crop_h;
 uint32_t strip_off, strip_bytes;
 uint32_t tile_w, tile_h;
 uint32_t tile_offs_off, tile_offs_cnt, tile_offs_typ;
 uint32_t tile_cnts_off, tile_cnts_cnt, tile_cnts_typ;
 uint16_t compression, photo, samples;
 uint16_t black[4];
 uint16_t white;
 uint16_t curve[4];
 uint8_t  has_curve, has_black, has_wb;
 float    wb[4];
} arw_info;

static int arw_parse_ifd(const r5_uhdr_io *io, uint64_t h, uint32_t off,
                         arw_info *info, uint32_t *subifd_out) {
 uint8_t cntb[2];
 if (io_read_at(io, h, off, cntb, 2)) return -1;
 uint16_t cnt = rd16le(cntb);
 if (cnt > 256u) return -1;
 uint8_t table[256*12];
 if (io_read_at(io,h,(uint64_t)off+2u,table,cnt*12u)) return -1;
 for (uint16_t i=0;i<cnt;i++) {
  const uint8_t *ent=table+12u*i;
  uint16_t tag = rd16le(ent), typ = rd16le(ent + 2);
  uint32_t n = rd32le(ent + 4), val = rd32le(ent + 8);
  if (tag == 0x014au && subifd_out) *subifd_out = val;
  else if (tag == 0x0100u) info->raw_w = (typ == 3u) ? rd16le(ent + 8) : val;
  else if (tag == 0x0101u) info->raw_h = (typ == 3u) ? rd16le(ent + 8) : val;
  else if (tag == 0x0103u) info->compression = rd16le(ent + 8);
  else if (tag == 0x0106u) info->photo = rd16le(ent + 8);
  else if (tag == 0x0115u) info->samples = rd16le(ent + 8);
  else if (tag == 0x0111u) info->strip_off = val;
  else if (tag == 0x0117u) info->strip_bytes = val;
  else if (tag == 0x0142u) info->tile_w = (typ == 3u) ? rd16le(ent + 8) : val;
  else if (tag == 0x0143u) info->tile_h = (typ == 3u) ? rd16le(ent + 8) : val;
  else if (tag == 0x0144u) { info->tile_offs_off = val; info->tile_offs_cnt = n; info->tile_offs_typ = typ; }
  else if (tag == 0x0145u) { info->tile_cnts_off = val; info->tile_cnts_cnt = n; info->tile_cnts_typ = typ; }
  else if (tag == 0xc61du) info->white = (typ == 3u) ? rd16le(ent + 8) : (uint16_t)val;
  else if (tag == 0x7010u && n == 4u) {
   uint8_t t[8];
   if (!io_read_at(io, h, val, t, 8)) {
    for (int k = 0; k < 4; k++) info->curve[k] = rd16le(t + k * 2);
    info->has_curve = 1;
   }
  } else if ((tag == 0x7310u || tag == 0xc61au) && n == 4u && !info->has_black) {
   uint8_t t[8];
   if (!io_read_at(io, h, val, t, 8)) {
    for (int k = 0; k < 4; k++) info->black[k] = rd16le(t + k * 2);
    info->has_black = 1;
   }
  } else if (tag == 0x7313u && n == 4u) {
   uint8_t t[8];
   if (!io_read_at(io, h, val, t, 8)) {
    for (int k = 0; k < 4; k++) {
     int16_t w = (int16_t)rd16le(t + k * 2);
     info->wb[k] = (w > 0) ? (float)w * (1.0f / 1024.0f) : 1.0f;
    }
    info->has_wb = 1;
   }
  } else if (tag == 0x74c7u && n == 2u) {
   uint8_t t[8];
   if (!io_read_at(io, h, val, t, 8)) { info->crop_x = rd32le(t); info->crop_y = rd32le(t + 4); }
  } else if (tag == 0x74c8u && n == 2u) {
   uint8_t t[8];
   if (!io_read_at(io, h, val, t, 8)) { info->crop_w = rd32le(t); info->crop_h = rd32le(t + 4); }
  } else if (tag == 0xc61fu && n == 2u && !info->crop_w) {
   if (typ == 3u) { info->crop_x = rd16le(ent + 8); info->crop_y = rd16le(ent + 10); }
   else if (typ == 4u) { uint8_t t[8]; if (!io_read_at(io, h, val, t, 8)) { info->crop_x = rd32le(t); info->crop_y = rd32le(t + 4); } }
  } else if (tag == 0xc620u && n == 2u && !info->crop_w) {
   if (typ == 3u) { info->crop_w = rd16le(ent + 8); info->crop_h = rd16le(ent + 10); }
   else if (typ == 4u) { uint8_t t[8]; if (!io_read_at(io, h, val, t, 8)) { info->crop_w = rd32le(t); info->crop_h = rd32le(t + 4); } }
  }
 }
 return 0;
}

static void build_sony_lut(const uint16_t curve[4], uint16_t lut[2048]) {
 int k[6] = {0, curve[0] >> 2, curve[1] >> 2, curve[2] >> 2, curve[3] >> 2, 4095};
 uint16_t y = 0;
 lut[0] = 0;
 uint32_t x = 0;
 for (int seg = 0; seg < 5; seg++) {
  int step = 1 << seg;
  int end = k[seg + 1] > 4095 ? 4095 : k[seg + 1];
  while ((int)x < end) {
   x++;
   uint32_t ny = (uint32_t)y + (uint32_t)step;
   y = (ny > 16383u) ? 16383u : (uint16_t)ny;
   if ((x & 1u) == 0u && (x >> 1) < 2048u) lut[x >> 1] = y;
  }
 }
}

static void decode_arw2_row(const uint8_t *src, uint16_t *dst, uint32_t raw_w, const uint16_t lut[2048]) {
 for (uint32_t col = 0; col + 32u <= raw_w; col += 32u) {
  for (int parity = 0; parity < 2; parity++) {
   const uint8_t *b = src + col + (uint32_t)parity * 16u;
   uint32_t w0 = rd32le(b);
   uint32_t maxv = w0 & 0x7ffu;
   uint32_t minv = (w0 >> 11) & 0x7ffu;
   uint32_t imax = (w0 >> 22) & 0x0fu;
   uint32_t imin = (w0 >> 26) & 0x0fu;
   int sh = 0;
   while (sh < 4 && ((uint32_t)0x80u << sh) <= (maxv - minv)) sh++;
   int bitpos = 30;
   for (uint32_t i = 0; i < 16u; i++) {
    uint32_t val;
    if (i == imax) val = maxv;
    else if (i == imin) val = minv;
    else {
     int byte_i = bitpos >> 3, bit_i = bitpos & 7;
     uint32_t word = (uint32_t)b[byte_i] | (byte_i < 15 ? ((uint32_t)b[byte_i + 1] << 8) : 0u);
     uint32_t d = (word >> bit_i) & 0x7fu;
     bitpos += 7;
     val = (d << sh) + minv;
     if (val > 2047u) val = 2047u;
    }
    dst[col + i * 2u + (uint32_t)parity] = lut[val];
   }
  }
 }
}

/* Decode one Lossless JPEG (SOF3, predictor 1, 1/2/4 components) tile into 16-bit Bayer tile_out[tw * th] */
static int decode_lj92_tile(const uint8_t *data, uint32_t len, uint16_t *tile_out,
                            uint32_t tw, uint32_t th, huff_dec ht[4], int ycc) {
 if (len < 4u || data[0] != 0xff || data[1] != 0xd8) return -1;
 u_zero(ht, 4 * sizeof(huff_dec));
 uint32_t pos = 2u;
 uint32_t prec = 0, sh = 0, sw = 0, ncomp = 0;
 uint8_t comp_id[4] = {0}, comp_ht[4] = {0};
 uint32_t sos_data = 0;

 while (pos + 4u <= len) {
  if (data[pos] != 0xff) { pos++; continue; }
  while (pos < len && data[pos] == 0xff) pos++;
  if (pos >= len) return -1;
  uint8_t m = data[pos++];
  if (m == 0xd9) return -1;
  if (m == 0x00 || (m >= 0xd0 && m <= 0xd8)) continue;
  if (pos + 2u > len) return -1;
  uint32_t slen = rd16be(data + pos); pos += 2u;
  if (slen < 2u || pos + slen - 2u > len) return -1;
  const uint8_t *p = data + pos;
  uint32_t pay = slen - 2u;
  pos += pay;

  if (m == 0xc4) { /* DHT */
   uint32_t q = 0;
   while (q < pay) {
    if (q + 17u > pay) return -1;
    uint32_t tid = p[q++] & 15u;
    if (tid > 3u) return -1;
    const uint8_t *cnts = p + q; q += 16u;
    uint32_t nv = 0;
    for (int i = 0; i < 16; i++) nv += cnts[i];
    if (nv > 256u || q + nv > pay) return -1;
    if (huff_build(&ht[tid], cnts, p + q, nv)) return -1;
    q += nv;
   }
  } else if (m == 0xc3) { /* SOF3 */
   if (pay < 6u) return -1;
   prec = p[0]; sh = rd16be(p + 1); sw = rd16be(p + 3); ncomp = p[5];
   if (prec < 8u || prec > 16u || !sw || !sh || (ncomp != 1u && ncomp != 2u && ncomp != 4u && ncomp != 3u)) return -1;
   if (pay != 6u + ncomp * 3u) return -1;
   if (ycc || ncomp==3u) {
    if (!ycc || ncomp!=3u || prec!=16u || sw!=tw || sh!=th || ((sw|sh)&1u) ||
        p[6]!=1 || p[9]!=2 || p[12]!=3 || p[7]!=0x22 || p[10]!=0x11 || p[13]!=0x11) return -1;
   }
   for (uint32_t i = 0; i < ncomp; i++) comp_id[i] = p[6u + i * 3u];
  } else if (m == 0xda) { /* SOS */
   if (!ncomp || pay != 4u + ncomp * 2u || p[0] != ncomp) return -1;
   if (ycc && (p[1]!=1 || p[3]!=2 || p[5]!=3 || p[8] || p[9])) return -1;
   for (uint32_t i = 0; i < ncomp; i++) {
    uint8_t cid = p[1u + i * 2u], td = p[2u + i * 2u] >> 4;
    uint32_t ci = 0;
    for (ci = 0; ci < ncomp; ci++) if (comp_id[ci] == cid) break;
    if (ci >= ncomp || td > 3u || !ht[td].valid) return -1;
    comp_ht[ci] = td;
   }
   /* Predictor Ss must be 1 (standard Sony lossless JPEG) */
   if (p[1u + ncomp * 2u] != 1u) return -1;
   sos_data = pos;
   break;
  }
 }
 if (!sos_data) return -1;

 /* Validate geometry matches Bayer tile tw x th */
 if (ncomp == 1u && (sw != tw || sh != th)) return -1;
 if (ncomp == 2u && (sw * 2u != tw || sh != th)) return -1;
 if (ncomp == 4u && (sw * 2u != tw || sh * 2u != th)) return -1;

 jbits jb; u_zero(&jb, sizeof(jb));
 jb.mem = data + sos_data; jb.mem_len = len - sos_data;
 int32_t init_pred = 1 << (prec - 1u);
 /* ILCE-7RM5 lossless M. Decode the luma plane only, consuming both
  * chroma codes per 2x2 MCU to keep the entropy reader synchronized. */
 if (ycc) {
  for (uint32_t y=0;y<th;y+=2) {
   uint16_t *row=tile_out+y*tw;
   for (uint32_t x=0;x<tw;x+=2) {
    for (unsigned i=0;i<6;i++) {
     if (jb.bcnt<32) jb_fill(&jb);
     int n=jb_decode_huff(&jb,&ht[comp_ht[i<4?0:i-3]]);
     if (n<0 || n>16) return -1;
     int d=n==16?32768:jb_extend(jb_getbits(&jb,n),n);
     if (i<4) {
      uint16_t *v=row+(i>>1)*tw+x+(i&1);
      int pred=(x || (i&1))?v[-1]:(i==2?row[0]:(y?tile_out[(y-2)*tw]:init_pred));
      *v=(uint16_t)(pred+d);
     }
    }
   }
  }
  return 0;
 }
 if(ncomp==4) for(unsigned t=0;t<4;t++) if(ht[t].valid) prep_diff(ht+t);
 int32_t row_first[4] = { init_pred, init_pred, init_pred, init_pred };

 for (uint32_t y = 0; y < sh; y++) {
  if (ncomp == 4u) {
   int32_t c0 = row_first[0], c1 = row_first[1], c2 = row_first[2], c3 = row_first[3];
   const huff_dec *h0 = &ht[comp_ht[0]], *h1 = &ht[comp_ht[1]], *h2 = &ht[comp_ht[2]], *h3 = &ht[comp_ht[3]];
   uint16_t *r0 = tile_out + (y * 2u) * tw;
   uint16_t *r1 = r0 + tw;
   for (uint32_t x = 0; x < sw; x++) {
    int d0=next_diff(&jb,h0);if(d0==-65536)return -1;
    c0=(c0+d0)&65535; r0[x*2u+0u]=(uint16_t)c0;
    int d1=next_diff(&jb,h1);if(d1==-65536)return -1;
    c1=(c1+d1)&65535; r0[x*2u+1u]=(uint16_t)c1;
    int d2=next_diff(&jb,h2);if(d2==-65536)return -1;
    c2=(c2+d2)&65535; r1[x*2u+0u]=(uint16_t)c2;
    int d3=next_diff(&jb,h3);if(d3==-65536)return -1;
    c3=(c3+d3)&65535; r1[x*2u+1u]=(uint16_t)c3;

    if (x == 0u) { row_first[0] = c0; row_first[1] = c1; row_first[2] = c2; row_first[3] = c3; }
   }
   continue;
  }
  int32_t cur[4];
  for (uint32_t c = 0; c < ncomp; c++) cur[c] = row_first[c];
  for (uint32_t x = 0; x < sw; x++) {
   for (uint32_t c = 0; c < ncomp; c++) {
    int s = jb_decode_huff(&jb, &ht[comp_ht[c]]);
    if (s < 0 || s > 16) return -1;
    int diff = (s == 0) ? 0 : (s == 16) ? 32768 : jb_extend(jb_getbits(&jb, s), s);
    int32_t v = (cur[c] + diff) & 0xffff;
    cur[c] = v;
    if (x == 0u) row_first[c] = v;
    uint16_t pv = (uint16_t)v;
    if (ncomp == 1u) {
     tile_out[y * tw + x] = pv;
    } else {
     tile_out[y * tw + x * 2u + c] = pv;
    }
   }
  }
 }
 return 0;
}

static int decode_arw_to_grid(const r5_uhdr_io *io, const char *arw_path,
                              uint32_t jpg_w, uint32_t jpg_h,
                              uint32_t gw, uint32_t gh,
                              float **y_raw_out, arw_info *info_out) {
 uint64_t h = 0;
 if (io->open_ro(io->ctx, arw_path, &h)) return R5_UHDR_ERR_IO;

 int rc = R5_UHDR_ERR_FORMAT;
 arw_info info; u_zero(&info, sizeof(info));
 info.white = 16383u;
 info.wb[0] = 2.0f; info.wb[1] = 1.0f; info.wb[2] = 1.0f; info.wb[3] = 1.5f;
 uint8_t hdr[8];
 if (io_read_at(io, h, 0, hdr, 8) || hdr[0] != 'I' || hdr[1] != 'I' || rd16le(hdr + 2) != 42u) {
  io->close(io->ctx, h); return R5_UHDR_ERR_FORMAT;
 }
 uint32_t subifd = 0;
 if (arw_parse_ifd(io, h, rd32le(hdr + 4), &info, &subifd)) { io->close(io->ctx, h); return R5_UHDR_ERR_FORMAT; }
 if (subifd && arw_parse_ifd(io, h, subifd, &info, 0)) { io->close(io->ctx, h); return R5_UHDR_ERR_FORMAT; }
 if (info.raw_w < 64u || info.raw_h < 64u || info.raw_w > 16384u || info.raw_h > 16384u) {
  io->close(io->ctx, h); return R5_UHDR_SKIP_UNSUPPORTED_RAW;
 }
 if (!info.crop_w || !info.crop_h) { info.crop_w = info.raw_w; info.crop_h = info.raw_h; }
 if (info.crop_w > info.raw_w || info.crop_h > info.raw_h ||
     info.crop_x > info.raw_w - info.crop_w || info.crop_y > info.raw_h - info.crop_h ||
     info.crop_w < 64u || info.crop_h < 64u || (info.compression == 32767u && info.raw_w % 32u)) {
  io->close(io->ctx,h); return R5_UHDR_SKIP_UNSUPPORTED_RAW;
 }
 if (!info.has_black) { info.black[0] = info.black[1] = info.black[2] = info.black[3] = 512u; }
 if (info.white <= info.black[0]) info.white = 16383u;

 /* Center-crop active RAW area to match JPG aspect ratio (supports 3:2, 16:9, 1:1, 4:3, 65:24!) */
 uint32_t eff_x = info.crop_x, eff_y = info.crop_y, eff_w = info.crop_w, eff_h = info.crop_h;
 if ((uint64_t)eff_w * jpg_h > (uint64_t)eff_h * jpg_w + jpg_h) {
  uint32_t nw = (uint32_t)(((uint64_t)eff_h * jpg_w / jpg_h) & ~1ull);
  if (nw >= 64u && nw < eff_w) { eff_x += ((eff_w - nw) >> 1) & ~1u; eff_w = nw; }
 } else if ((uint64_t)eff_h * jpg_w > (uint64_t)eff_w * jpg_h + jpg_w) {
  uint32_t nh = (uint32_t)(((uint64_t)eff_w * jpg_h / jpg_w) & ~1ull);
  if (nh >= 64u && nh < eff_h) { eff_y += ((eff_h - nh) >> 1) & ~1u; eff_h = nh; }
 }

 float *y_raw = (float *)io->alloc(io->ctx, (size_t)gw * gh * sizeof(float));
 if (!y_raw) { io->close(io->ctx, h); return R5_UHDR_ERR_NOMEM; }
 u_zero(y_raw, (size_t)gw * gh * sizeof(float));

 float blk = (float)info.black[0];
 float inv_rng = 1.0f / (float)(info.white - info.black[0]);
 float wr = info.wb[0], wg = info.wb[1], wb = info.wb[3];

 int is_arw2 = (info.compression == 32767u && info.strip_bytes == info.raw_w * info.raw_h && info.has_curve);
 int is_uncomp = (info.compression == 1u && info.strip_bytes == info.raw_w * info.raw_h * 2u);
 int is_lj92 = (info.compression == 7u && info.tile_w >= 64u && info.tile_h >= 64u &&
                info.tile_w <= 1024u && info.tile_h <= 1024u &&
                (info.tile_w & 1u) == 0u && (info.tile_h & 1u) == 0u &&
                info.tile_offs_cnt > 0u && info.tile_offs_cnt == info.tile_cnts_cnt &&
                info.tile_offs_cnt <= 2048u);

 if (is_arw2 || is_uncomp) {
  uint16_t *lut = 0;
  if (is_arw2) {
   lut = (uint16_t *)io->alloc(io->ctx, 2048u * sizeof(uint16_t));
   if (!lut) { rc = R5_UHDR_ERR_NOMEM; goto fail; }
   build_sony_lut(info.curve, lut);
  }
  uint32_t row_stride = is_arw2 ? info.raw_w : (info.raw_w * 2u);
  uint8_t *rb = (uint8_t *)io->alloc(io->ctx, (size_t)row_stride * 2u);
  uint16_t *dec = (uint16_t *)io->alloc(io->ctx, (size_t)info.raw_w * 2u * sizeof(uint16_t));
  if (!rb || !dec) {
   if (lut) io->free(io->ctx, lut);
   if (rb) io->free(io->ctx, rb);
   if (dec) io->free(io->ctx, dec);
   rc = R5_UHDR_ERR_NOMEM; goto fail;
  }
  uint16_t *dec0 = dec, *dec1 = dec + info.raw_w;
  for (uint32_t gy = 0; gy < gh; gy++) {
   if ((gy & 15u) == 0u && !u_alive(io)) {
    if (lut) io->free(io->ctx, lut);
    io->free(io->ctx, rb); io->free(io->ctx, dec);
    rc = R5_UHDR_CANCELED; goto fail;
   }
   uint32_t ry = eff_y + ((uint32_t)((uint64_t)gy * eff_h / gh) & ~1u);
   if (ry + 1u >= info.raw_h) ry = (info.raw_h - 2u) & ~1u;
   if (io_read_at(io, h, (uint64_t)info.strip_off + (uint64_t)ry * row_stride, rb, row_stride * 2u)) {
    if (lut) io->free(io->ctx, lut);
    io->free(io->ctx, rb); io->free(io->ctx, dec);
    rc = R5_UHDR_ERR_IO; goto fail;
   }
   if (is_arw2) {
    decode_arw2_row(rb, dec0, info.raw_w, lut);
    decode_arw2_row(rb + row_stride, dec1, info.raw_w, lut);
   } else {
    for (uint32_t i = 0; i < info.raw_w; i++) {
     dec0[i] = rd16le(rb + i * 2u);
     dec1[i] = rd16le(rb + row_stride + i * 2u);
    }
   }
   float *dst = y_raw + (size_t)gy * gw;
   for (uint32_t gx = 0; gx < gw; gx++) {
    uint32_t rx = eff_x + ((uint32_t)((uint64_t)gx * eff_w / gw) & ~1u);
    if (rx + 1u >= info.raw_w) rx = (info.raw_w - 2u) & ~1u;
    float r = ((float)dec0[rx] > blk ? (float)dec0[rx] - blk : 0.0f) * inv_rng * wr;
    float g1 = (float)dec0[rx + 1u] > blk ? (float)dec0[rx + 1u] - blk : 0.0f;
    float g2 = (float)dec1[rx] > blk ? (float)dec1[rx] - blk : 0.0f;
    float g = 0.5f * (g1 + g2) * inv_rng * wg;
    float b = ((float)dec1[rx + 1u] > blk ? (float)dec1[rx + 1u] - blk : 0.0f) * inv_rng * wb;
    dst[gx] = 0.2126f * r + 0.7152f * g + 0.0722f * b;
   }
  }
  if (lut) io->free(io->ctx, lut);
  io->free(io->ctx, rb); io->free(io->ctx, dec);
  rc = R5_UHDR_OK;
 } else if (is_lj92) {
  uint32_t nt = info.tile_offs_cnt;
  uint32_t tx_cnt = (info.raw_w + info.tile_w - 1u) / info.tile_w;
  uint32_t ty_cnt = (info.raw_h + info.tile_h - 1u) / info.tile_h;
  if (tx_cnt * ty_cnt != nt) { rc = R5_UHDR_SKIP_UNSUPPORTED_RAW; goto fail; }

  uint32_t *toffs = (uint32_t *)io->alloc(io->ctx, nt * sizeof(uint32_t));
  uint32_t *tcnts = (uint32_t *)io->alloc(io->ctx, nt * sizeof(uint32_t));
  uint16_t *tbuf = (uint16_t *)io->alloc(io->ctx, (size_t)info.tile_w * info.tile_h * sizeof(uint16_t));
  huff_dec *ht = (huff_dec *)io->alloc(io->ctx, 4u * sizeof(huff_dec));
  uint8_t *tcomp = 0; uint32_t tcomp_cap = 0;
  if (!toffs || !tcnts || !tbuf || !ht) {
   if (toffs) io->free(io->ctx, toffs);
   if (tcnts) io->free(io->ctx, tcnts);
   if (tbuf) io->free(io->ctx, tbuf);
   if (ht) io->free(io->ctx, ht);
   rc = R5_UHDR_ERR_NOMEM; goto fail;
  }
  if (nt == 1u) {
   toffs[0] = info.tile_offs_off; tcnts[0] = info.tile_cnts_off;
  } else {
   uint8_t *raw_o = (uint8_t *)toffs, *raw_c = (uint8_t *)tcnts;
   if (io_read_at(io, h, info.tile_offs_off, raw_o, nt * 4u) ||
       io_read_at(io, h, info.tile_cnts_off, raw_c, nt * 4u)) {
    io->free(io->ctx, toffs); io->free(io->ctx, tcnts); io->free(io->ctx, tbuf); io->free(io->ctx, ht);
    rc = R5_UHDR_ERR_IO; goto fail;
   }
   for (uint32_t i = 0; i < nt; i++) { toffs[i] = rd32le(raw_o + i * 4u); tcnts[i] = rd32le(raw_c + i * 4u); }
  }

  for (uint32_t ty = 0; ty < ty_cnt; ty++) {
   uint32_t tile_y0 = ty * info.tile_h, tile_y1 = tile_y0 + info.tile_h;
   if (tile_y1 <= eff_y || tile_y0 >= eff_y + eff_h) continue;
   for (uint32_t tx = 0; tx < tx_cnt; tx++) {
    if (!u_alive(io)) { rc = R5_UHDR_CANCELED; goto lj_done; }
    uint32_t tile_x0 = tx * info.tile_w, tile_x1 = tile_x0 + info.tile_w;
    if (tile_x1 <= eff_x || tile_x0 >= eff_x + eff_w) continue;
    uint32_t idx = ty * tx_cnt + tx;
    uint32_t nb = tcnts[idx];
    if (!nb || nb > 2u * 1024u * 1024u) { rc = R5_UHDR_SKIP_UNSUPPORTED_RAW; goto lj_done; }
    if (nb > tcomp_cap) {
     if (tcomp) io->free(io->ctx, tcomp);
     tcomp = (uint8_t *)io->alloc(io->ctx, nb);
     if (!tcomp) { rc = R5_UHDR_ERR_NOMEM; goto lj_done; }
     tcomp_cap = nb;
    }
    if (io_read_at(io, h, toffs[idx], tcomp, nb)) { rc = R5_UHDR_ERR_IO; goto lj_done; }
    if (decode_lj92_tile(tcomp, nb, tbuf, info.tile_w, info.tile_h, ht, info.photo==6 && info.samples==3)) {
     rc = R5_UHDR_SKIP_UNSUPPORTED_RAW; goto lj_done;
    }
    /* Sample all grid points (gx, gy) whose Bayer (rx, ry) falls inside this tile */
    uint32_t gy0 = (tile_y0 <= eff_y) ? 0u : (uint32_t)((uint64_t)(tile_y0 - eff_y) * gh / eff_h);
    uint32_t gy1 = (tile_y1 >= eff_y + eff_h) ? gh : (uint32_t)(((uint64_t)(tile_y1 - eff_y) * gh + eff_h - 1u) / eff_h);
    if (gy1 > gh) gy1 = gh;
    uint32_t gx0 = (tile_x0 <= eff_x) ? 0u : (uint32_t)((uint64_t)(tile_x0 - eff_x) * gw / eff_w);
    uint32_t gx1 = (tile_x1 >= eff_x + eff_w) ? gw : (uint32_t)(((uint64_t)(tile_x1 - eff_x) * gw + eff_w - 1u) / eff_w);
    if (gx1 > gw) gx1 = gw;
    for (uint32_t gy = gy0; gy < gy1; gy++) {
     uint32_t ry = eff_y + ((uint32_t)((uint64_t)gy * eff_h / gh) & ~1u);
     if (ry < tile_y0 || ry + 1u >= tile_y1) continue;
     uint32_t ly = ry - tile_y0;
     const uint16_t *r0 = tbuf + ly * info.tile_w;
     const uint16_t *r1 = r0 + info.tile_w;
     float *dst = y_raw + (size_t)gy * gw;
     for (uint32_t gx = gx0; gx < gx1; gx++) {
      uint32_t rx = eff_x + ((uint32_t)((uint64_t)gx * eff_w / gw) & ~1u);
      if (rx < tile_x0 || rx + 1u >= tile_x1) continue;
      uint32_t lx = rx - tile_x0;
      if (info.photo==6 && info.samples==3) {
       float lum=0.25f*(r0[lx]+r1[lx]+r0[lx+1]+r1[lx+1]);
       dst[gx]=lum>blk?(lum-blk)/(32767.f-blk):0.f;
       continue;
      }
      float r = ((float)r0[lx] > blk ? (float)r0[lx] - blk : 0.0f) * inv_rng * wr;
      float g1 = (float)r0[lx + 1u] > blk ? (float)r0[lx + 1u] - blk : 0.0f;
      float g2 = (float)r1[lx] > blk ? (float)r1[lx] - blk : 0.0f;
      float g = 0.5f * (g1 + g2) * inv_rng * wg;
      float b = ((float)r1[lx + 1u] > blk ? (float)r1[lx + 1u] - blk : 0.0f) * inv_rng * wb;
      dst[gx] = 0.2126f * r + 0.7152f * g + 0.0722f * b;
     }
    }
   }
  }
  rc = R5_UHDR_OK;
lj_done:
  if (tcomp) io->free(io->ctx, tcomp);
  io->free(io->ctx, toffs); io->free(io->ctx, tcnts);
  io->free(io->ctx, tbuf); io->free(io->ctx, ht);
  if (rc != R5_UHDR_OK) goto fail;
 } else {
  rc = R5_UHDR_SKIP_UNSUPPORTED_RAW;
  goto fail;
 }

 io->close(io->ctx, h);
 *y_raw_out = y_raw;
 *info_out = info;
 return R5_UHDR_OK;

fail:
 io->free(io->ctx, y_raw);
 io->close(io->ctx, h);
 return rc;
}

/* ---------------- Separable Box Blur ---------------- */
static void box_blur(float *img, float *tmp, uint32_t w, uint32_t h, int r) {
 float inv = 1.0f / (float)(2 * r + 1);
 for (uint32_t y = 0; y < h; y++) {
  const float *row = img + (size_t)y * w;
  float *dst = tmp + (size_t)y * w;
  float sum = row[0] * (float)(r + 1);
  for (int k = 1; k <= r; k++) sum += row[(uint32_t)k < w ? (uint32_t)k : w - 1u];
  for (uint32_t x = 0; x < w; x++) {
   dst[x] = sum * inv;
   uint32_t ax = x + (uint32_t)r + 1u; if (ax >= w) ax = w - 1u;
   int sx = (int)x - r; if (sx < 0) sx = 0;
   sum += row[ax] - row[sx];
  }
 }
 for (uint32_t x = 0; x < w; x++) {
  float sum = tmp[x] * (float)(r + 1);
  for (int k = 1; k <= r; k++) sum += tmp[(size_t)((uint32_t)k < h ? (uint32_t)k : h - 1u) * w + x];
  for (uint32_t y = 0; y < h; y++) {
   img[(size_t)y * w + x] = sum * inv;
   uint32_t ay = y + (uint32_t)r + 1u; if (ay >= h) ay = h - 1u;
   int sy = (int)y - r; if (sy < 0) sy = 0;
   sum += tmp[(size_t)ay * w + x] - tmp[(size_t)sy * w + x];
  }
 }
}

/* ---------------- Freestanding Formatting Helpers (no snprintf) ---------------- */
static char *put_str(char *p, const char *s) { while (*s) *p++ = *s++; return p; }
static char *put_u32(char *p, uint32_t v) {
 char tmp[12]; int n = 0;
 do { tmp[n++] = (char)('0' + (v % 10u)); v /= 10u; } while (v);
 while (n--) *p++ = tmp[n];
 return p;
}
static char *put_fixed6(char *p, uint32_t scaled_1e6) {
 p = put_u32(p, scaled_1e6 / 1000000u);
 *p++ = '.';
 uint32_t frac = scaled_1e6 % 1000000u;
 uint32_t div = 100000u;
 for (int i = 0; i < 6; i++) { *p++ = (char)('0' + ((frac / div) % 10u)); div /= 10u; }
 return p;
}

/* ---------------- Pure-C Baseline Grayscale JPEG Encoder ---------------- */
static const float dct8[8][8] = {
 {+0.35355339f,+0.35355339f,+0.35355339f,+0.35355339f,+0.35355339f,+0.35355339f,+0.35355339f,+0.35355339f},
 {+0.49039264f,+0.41573481f,+0.27778512f,+0.09754516f,-0.09754516f,-0.27778512f,-0.41573481f,-0.49039264f},
 {+0.46193977f,+0.19134172f,-0.19134172f,-0.46193977f,-0.46193977f,-0.19134172f,+0.19134172f,+0.46193977f},
 {+0.41573481f,-0.09754516f,-0.49039264f,-0.27778512f,+0.27778512f,+0.49039264f,+0.09754516f,-0.41573481f},
 {+0.35355339f,-0.35355339f,-0.35355339f,+0.35355339f,+0.35355339f,-0.35355339f,-0.35355339f,+0.35355339f},
 {+0.27778512f,-0.49039264f,+0.09754516f,+0.41573481f,-0.41573481f,-0.09754516f,+0.49039264f,-0.27778512f},
 {+0.19134172f,-0.46193977f,+0.46193977f,-0.19134172f,-0.19134172f,+0.46193977f,-0.46193977f,+0.19134172f},
 {+0.09754516f,-0.27778512f,+0.41573481f,-0.49039264f,+0.49039264f,-0.41573481f,+0.27778512f,-0.09754516f}
};
static const uint8_t zigzag[64] = {
  0, 1, 8,16, 9, 2, 3,10, 17,24,32,25,18,11, 4, 5,
 12,19,26,33,40,48,41,34, 27,20,13, 6, 7,14,21,28,
 35,42,49,56,57,50,43,36, 29,22,15,23,30,37,44,51,
 58,59,52,45,38,31,39,46, 53,60,61,54,47,55,62,63
};
/* Annex K standard luminance Q-table scaled to Q=88 (factor=24%) in natural order */
static const uint8_t q88_nat[64] = {
  4, 3, 2, 4, 6,10,12,15,  3, 3, 3, 5, 6,14,14,13,
  3, 3, 4, 6,10,14,17,13,  3, 4, 5, 7,12,21,19,15,
  4, 5, 9,13,16,26,25,18,  6, 8,13,15,19,25,27,22,
 12,15,19,21,25,29,29,24, 17,22,23,24,27,24,25,24
};
static const uint8_t dc_bits[16] = {0,1,5,1,1,1,1,1,1,0,0,0,0,0,0,0};
static const uint8_t dc_vals[12] = {0,1,2,3,4,5,6,7,8,9,10,11};
static const uint8_t ac_bits[16] = {0,2,1,3,3,2,4,3,5,5,4,4,0,0,1,125};
static const uint8_t ac_vals[162] = {
 0x01,0x02,0x03,0x00,0x04,0x11,0x05,0x12,0x21,0x31,0x41,0x06,0x13,0x51,0x61,0x07,
 0x22,0x71,0x14,0x32,0x81,0x91,0xa1,0x08,0x23,0x42,0xb1,0xc1,0x15,0x52,0xd1,0xf0,
 0x24,0x33,0x62,0x72,0x82,0x09,0x0a,0x16,0x17,0x18,0x19,0x1a,0x25,0x26,0x27,0x28,
 0x29,0x2a,0x34,0x35,0x36,0x37,0x38,0x39,0x3a,0x43,0x44,0x45,0x46,0x47,0x48,0x49,
 0x4a,0x53,0x54,0x55,0x56,0x57,0x58,0x59,0x5a,0x63,0x64,0x65,0x66,0x67,0x68,0x69,
 0x6a,0x73,0x74,0x75,0x76,0x77,0x78,0x79,0x7a,0x83,0x84,0x85,0x86,0x87,0x88,0x89,
 0x8a,0x92,0x93,0x94,0x95,0x96,0x97,0x98,0x99,0x9a,0xa2,0xa3,0xa4,0xa5,0xa6,0xa7,
 0xa8,0xa9,0xaa,0xb2,0xb3,0xb4,0xb5,0xb6,0xb7,0xb8,0xb9,0xba,0xc2,0xc3,0xc4,0xc5,
 0xc6,0xc7,0xc8,0xc9,0xca,0xd2,0xd3,0xd4,0xd5,0xd6,0xd7,0xd8,0xd9,0xda,0xe1,0xe2,
 0xe3,0xe4,0xe5,0xe6,0xe7,0xe8,0xe9,0xea,0xf1,0xf2,0xf3,0xf4,0xf5,0xf6,0xf7,0xf8,
 0xf9,0xfa
};

typedef struct {
 uint8_t *buf;
 uint32_t len, cap;
 uint32_t bbuf;
 int bcnt;
 int oom;
} jenc;

static void je_byte(jenc *e, uint8_t b) {
 if (e->len < e->cap) e->buf[e->len++] = b; else e->oom = 1;
}
static void je_bytes(jenc *e, const void *p, uint32_t n) {
 if (e->len + n <= e->cap) { u_copy(e->buf + e->len, p, n); e->len += n; } else e->oom = 1;
}
static void je_bits(jenc *e, uint32_t code, int n) {
 e->bbuf = (e->bbuf << n) | (code & ((1u << n) - 1u));
 e->bcnt += n;
 while (e->bcnt >= 8) {
  e->bcnt -= 8;
  uint8_t b = (uint8_t)(e->bbuf >> e->bcnt);
  je_byte(e, b);
  if (b == 0xffu) je_byte(e, 0x00u);
 }
}
static void je_build_enc(const uint8_t bits[16], const uint8_t *vals, uint16_t codes[256], uint8_t lens[256]) {
 u_zero(codes, 256u * 2u); u_zero(lens, 256u);
 uint32_t code = 0, k = 0;
 for (uint32_t b = 1; b <= 16; b++) {
  for (uint32_t i = 0; i < bits[b - 1]; i++) {
   uint8_t sym = vals[k++];
   codes[sym] = (uint16_t)code; lens[sym] = (uint8_t)b;
   code++;
  }
  code <<= 1;
 }
}
static int bit_cat(int v) {
 int a = v < 0 ? -v : v, n = 0;
 while (a) { a >>= 1; n++; }
 return n;
}

static uint8_t *encode_gainmap_jpeg(const r5_uhdr_io *io, const uint8_t *gm,
                                    uint32_t w, uint32_t h, uint32_t max_stops_1e6,
                                    uint32_t *out_len) {
 /* Worst-case output buffer: 4 KiB header + w * h bytes (grayscale Q=88 is ~0.08 B/px) */
 uint32_t cap = w * h + 8192u;
 uint8_t *buf = (uint8_t *)io->alloc(io->ctx, cap);
 if (!buf) return 0;

 jenc e = { buf, 0, cap, 0, 0, 0 };
 /* SOI */
 je_byte(&e, 0xff); je_byte(&e, 0xd8);

 /* APP2: 89-byte ISO 21496-1 Gain Map metadata */
 uint8_t iso[89]; u_zero(iso, sizeof(iso));
 static const char urn[] = "urn:iso:std:iso:ts:21496:-1";
 u_copy(iso, urn, 28u);
 uint8_t *ip = iso + 28;
 wr16be(ip + 0, 0); wr16be(ip + 2, 0);
 ip[4] = 0x40u; /* single-channel, use_base_colour_space */
 wr32be(ip + 5, 0);              wr32be(ip + 9, 1);
 wr32be(ip + 13, max_stops_1e6); wr32be(ip + 17, 1000000u);
 wr32be(ip + 21, 0);             wr32be(ip + 25, 1);
 wr32be(ip + 29, max_stops_1e6); wr32be(ip + 33, 1000000u);
 wr32be(ip + 37, 1);             wr32be(ip + 41, 1);
 wr32be(ip + 45, 1);             wr32be(ip + 49, 64);
 wr32be(ip + 53, 1);             wr32be(ip + 57, 64);
 {
  uint8_t mh[4] = { 0xff, 0xe2, 0, 0 };
  wr16be(mh + 2, (uint16_t)(sizeof(iso) + 2u));
  je_bytes(&e, mh, 4); je_bytes(&e, iso, sizeof(iso));
 }

 /* APP1: Ultra HDR XMP (hdrgm:Version="1.0") */
 {
  char xmp[768], *xp = xmp;
  xp = put_str(xp, "http://ns.adobe.com/xap/1.0/");
  *xp++ = 0;
  xp = put_str(xp, "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"r5_uhdr\">"
                   "<rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">"
                   "<rdf:Description rdf:about=\"\" xmlns:hdrgm=\"http://ns.adobe.com/hdr-gain-map/1.0/\" "
                   "hdrgm:Version=\"1.0\" hdrgm:GainMapMin=\"0\" hdrgm:GainMapMax=\"");
  xp = put_fixed6(xp, max_stops_1e6);
  xp = put_str(xp, "\" hdrgm:Gamma=\"1\" hdrgm:OffsetSDR=\"0.015625\" hdrgm:OffsetHDR=\"0.015625\" "
                   "hdrgm:HDRCapacityMin=\"0\" hdrgm:HDRCapacityMax=\"");
  xp = put_fixed6(xp, max_stops_1e6);
  xp = put_str(xp, "\" hdrgm:BaseRenditionIsHDR=\"False\"/></rdf:RDF></x:xmpmeta>");
  uint32_t xn = (uint32_t)(xp - xmp);
  uint8_t mh[4] = { 0xff, 0xe1, 0, 0 };
  wr16be(mh + 2, (uint16_t)(xn + 2u));
  je_bytes(&e, mh, 4); je_bytes(&e, xmp, xn);
 }

 /* DQT (zigzag order) */
 {
  uint8_t dqt[69];
  dqt[0] = 0xff; dqt[1] = 0xdb; wr16be(dqt + 2, 67); dqt[4] = 0;
  for (int i = 0; i < 64; i++) dqt[5 + i] = q88_nat[zigzag[i]];
  je_bytes(&e, dqt, 69);
 }
 /* SOF0 (1 component, 1x1) */
 {
  uint8_t sof[13] = { 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0 };
  wr16be(sof + 5, (uint16_t)h); wr16be(sof + 7, (uint16_t)w);
  je_bytes(&e, sof, 13);
 }
 /* DHT DC0 & AC0 */
 {
  uint8_t dh[5] = { 0xff, 0xc4, 0, 31, 0x00 };
  je_bytes(&e, dh, 5); je_bytes(&e, dc_bits, 16); je_bytes(&e, dc_vals, 12);
  uint8_t ah[5] = { 0xff, 0xc4, 0, 181, 0x10 };
  je_bytes(&e, ah, 5); je_bytes(&e, ac_bits, 16); je_bytes(&e, ac_vals, 162);
 }
 /* SOS */
 {
  uint8_t sos[10] = { 0xff, 0xda, 0, 8, 1, 1, 0x00, 0, 63, 0 };
  je_bytes(&e, sos, 10);
 }

 uint16_t dc_code[256], ac_code[256];
 uint8_t dc_len[256], ac_len[256];
 je_build_enc(dc_bits, dc_vals, dc_code, dc_len);
 je_build_enc(ac_bits, ac_vals, ac_code, ac_len);

 float inv_q[64];
 for (int i = 0; i < 64; i++) inv_q[i] = 1.0f / (float)q88_nat[i];

 int prev_dc = 0;
 float tmp[64], blk[64];
 int qzz[64];

 for (uint32_t by = 0; by < h; by += 8u) {
  for (uint32_t bx = 0; bx < w; bx += 8u) {
   /* Load 8x8 block with edge clamping, level-shifted by -128 */
   for (uint32_t r = 0; r < 8u; r++) {
    uint32_t yy = (by + r < h) ? (by + r) : (h - 1u);
    const uint8_t *row = gm + (size_t)yy * w;
    for (uint32_t c = 0; c < 8u; c++) {
     uint32_t xx = (bx + c < w) ? (bx + c) : (w - 1u);
     blk[r * 8u + c] = (float)row[xx] - 128.0f;
    }
   }
   /* 2D separable DCT: tmp = blk * dct8^T, then coeff = dct8 * tmp */
   for (int r = 0; r < 8; r++) {
    const float *in = blk + r * 8;
    for (int u = 0; u < 8; u++) {
     const float *cu = dct8[u];
     tmp[r * 8 + u] = in[0]*cu[0] + in[1]*cu[1] + in[2]*cu[2] + in[3]*cu[3] +
                      in[4]*cu[4] + in[5]*cu[5] + in[6]*cu[6] + in[7]*cu[7];
    }
   }
   for (int v = 0; v < 8; v++) {
    const float *cv = dct8[v];
    for (int u = 0; u < 8; u++) {
     float s = tmp[0*8+u]*cv[0] + tmp[1*8+u]*cv[1] + tmp[2*8+u]*cv[2] + tmp[3*8+u]*cv[3] +
               tmp[4*8+u]*cv[4] + tmp[5*8+u]*cv[5] + tmp[6*8+u]*cv[6] + tmp[7*8+u]*cv[7];
     float qf = s * inv_q[v * 8 + u];
     int qi = (int)(qf >= 0.0f ? (qf + 0.5f) : (qf - 0.5f));
     qzz[v * 8 + u] = qi;
    }
   }
   /* Encode DC */
   int dc = qzz[0];
   int diff = dc - prev_dc;
   prev_dc = dc;
   int cat = bit_cat(diff);
   if (cat > 11) cat = 11;
   je_bits(&e, dc_code[cat], dc_len[cat]);
   if (cat) je_bits(&e, (uint32_t)(diff < 0 ? (diff + (1 << cat) - 1) : diff), cat);

   /* Encode AC in zigzag order */
   int last = 63;
   while (last > 0 && qzz[zigzag[last]] == 0) last--;
   int zero_run = 0;
   for (int k = 1; k <= last; k++) {
    int val = qzz[zigzag[k]];
    if (val == 0) {
     zero_run++;
    } else {
     while (zero_run >= 16) { je_bits(&e, ac_code[0xf0], ac_len[0xf0]); zero_run -= 16; }
     int acat = bit_cat(val);
     if (acat > 10) acat = 10;
     uint8_t sym = (uint8_t)((zero_run << 4) | acat);
     je_bits(&e, ac_code[sym], ac_len[sym]);
     je_bits(&e, (uint32_t)(val < 0 ? (val + (1 << acat) - 1) : val), acat);
     zero_run = 0;
    }
   }
   if (last < 63) je_bits(&e, ac_code[0x00], ac_len[0x00]); /* EOB */
  }
 }
 /* Flush remaining bits padded with 1s, then EOI */
 if (e.bcnt > 0) je_bits(&e, 0x7fu, 8 - e.bcnt);
 je_byte(&e, 0xff); je_byte(&e, 0xd9);

 if (e.oom) { io->free(io->ctx, buf); return 0; }
 *out_len = e.len;
 return buf;
}

/* ---------------- Lossless Streaming Splicer (Preserves Sony APP2 MPF Preview!) ---------------- */
typedef struct {
 uint32_t attr, size, offset, dep;
} mpf_entry;

typedef struct {
 uint32_t ins_off;          /* Where to insert XMP + ISO APP2 */
 uint32_t old_mpf_off;      /* Offset of existing APP2 MPF segment (0 if none) */
 uint32_t old_mpf_seg_len;  /* Full segment length including FF E2 + 2-byte len */
 uint32_t old_mpf_count;    /* Number of entries in existing MPF (0 if none) */
 mpf_entry entries[8];
 uint32_t orig_primary_end; /* Primary JPEG end offset (Entry 0 size if MPF present, else file_len) */
 int already_hdr;
} jpg_scan_info;

static uint16_t tiff_r16(const uint8_t *p, int le) { return le ? rd16le(p) : rd16be(p); }
static uint32_t tiff_r32(const uint8_t *p, int le) { return le ? rd32le(p) : rd32be(p); }

static int parse_existing_mpf(const uint8_t *pay, uint32_t pay_len, jpg_scan_info *si) {
 /* pay starts at "MPF\0" */
 if (pay_len < 20u || !u_eq(pay, "MPF\0", 4u)) return -1;
 const uint8_t *t = pay + 4u;
 uint32_t tlen = pay_len - 4u;
 int le;
 if (t[0] == 'I' && t[1] == 'I') le = 1;
 else if (t[0] == 'M' && t[1] == 'M') le = 0;
 else return -1;
 if (tiff_r16(t + 2, le) != 0x002au) return -1;
 uint32_t ifd = tiff_r32(t + 4, le);
 if (ifd > tlen - 2u) return -1;
 uint16_t cnt = tiff_r16(t + ifd, le);
 if (ifd + 2u + (uint32_t)cnt * 12u > tlen) return -1;
 uint32_t nimg = 0, ent_off = 0, ent_bytes = 0;
 for (uint16_t i = 0; i < cnt; i++) {
  const uint8_t *e = t + ifd + 2u + (uint32_t)i * 12u;
  uint16_t tag = tiff_r16(e, le);
  uint32_t n = tiff_r32(e + 4, le), val = tiff_r32(e + 8, le);
  if (tag == 0xb001u) nimg = val;
  else if (tag == 0xb002u) { ent_bytes = n; ent_off = val; }
 }
 if (!nimg || nimg > 7u || ent_bytes < nimg * 16u || ent_off > tlen || nimg * 16u > tlen - ent_off) return -1;
 if (pay_len>1024u) {
  if (nimg!=2 || ent_off!=50 || ent_bytes!=32 || cnt!=3 || ifd!=8) return -1;
  for (uint32_t at=82; at<tlen; ++at) if (t[at]) return -1;
 }
 si->old_mpf_count = nimg;
 for (uint32_t i = 0; i < nimg; i++) {
  const uint8_t *me = t + ent_off + i * 16u;
  si->entries[i].attr   = tiff_r32(me + 0, le);
  si->entries[i].size   = tiff_r32(me + 4, le);
  si->entries[i].offset = tiff_r32(me + 8, le);
  si->entries[i].dep    = tiff_r32(me + 12, le);
 }
 return 0;
}

static int splice_ultrahdr_jpg(const r5_uhdr_io *io, const char *jpg_path, const char *out_path,
                               const uint8_t *gm_jpg, uint32_t gm_len,
                               uint32_t *had_mpf_out, uint32_t *out_bytes_out) {
 uint64_t fin = 0, fout = 0;
 if (io->open_ro(io->ctx, jpg_path, &fin)) return R5_UHDR_ERR_IO;
 uint8_t *chunk = (uint8_t *)io->alloc(io->ctx, 65536u);
 if (!chunk) { io->close(io->ctx, fin); return R5_UHDR_ERR_NOMEM; }

 int rc = R5_UHDR_ERR_FORMAT;
 /* Measure total input JPG file size by seeking/scanning via 64 KiB chunks?
  * Wait: Fsys_Seek wrapper only supports SEEK_SET(0), so get exact length cleanly
  * while scanning header and then streaming; or read to EOF first?
  * Actually, we need exact base_len BEFORE writing MPF in the header!
  * Let's measure base_len cleanly via streaming read? Wait: reading 20 MB once just to
  * find length wastes I/O! Better: check header first (~4 KiB), and find file size via
  * binary search with seek+1-byte read (~25 seeks = < 1 ms!)! */
 uint64_t lo = 0, hi = 1u;
 {
  uint8_t b1; uint64_t got = 0;
  /* Exponential probe up to 256 MiB */
  while (hi <= (256ull << 20)) {
   if (io->seek(io->ctx, fin, (int64_t)hi)) break;
   got = 0;
   if (io->read(io->ctx, fin, &b1, 1, &got) || !got) break;
   lo = hi + 1u; hi <<= 1;
  }
  while (lo < hi) {
   uint64_t mid = lo + ((hi - lo) >> 1);
   got = 0;
   if (!io->seek(io->ctx, fin, (int64_t)mid) && !io->read(io->ctx, fin, &b1, 1, &got) && got == 1u)
    lo = mid + 1u;
   else
    hi = mid;
  }
 }
 uint64_t base_len64 = lo;
 if (io->expected_size && lo!=io->expected_size) goto done;
 if (base_len64 < 64u || base_len64 > 0x70000000ull) goto done;
 uint32_t base_len = (uint32_t)base_len64;

 /* Verify JPG ends with EOI (FF D9) */
 uint8_t eoi2[2];
 if (io_read_at(io, fin, base_len - 2u, eoi2, 2) || eoi2[0] != 0xff || eoi2[1] != 0xd9) goto done;

 /* Scan primary JPEG segments from SOI to SOS */
 jpg_scan_info si; u_zero(&si, sizeof(si));
 si.ins_off = 2u;
 si.orig_primary_end = base_len;
 uint8_t mh[4];
 if (io_read_at(io, fin, 0, mh, 2) || mh[0] != 0xff || mh[1] != 0xd8) goto done;

 uint32_t pos = 2u;
 while (pos + 4u <= base_len) {
  if (io_read_at(io, fin, pos, mh, 4)) goto done;
  if (mh[0] != 0xff) goto done;
  uint8_t m = mh[1];
  if (m == 0xda || m == 0xd9) break; /* SOS / EOI */
  uint32_t slen = rd16be(mh + 2);
  if (slen < 2u || pos + 2u + slen > base_len) goto done;
  uint32_t full_seg = 2u + slen;
  uint32_t pay_len = slen - 2u;

  /* Insert after the first APP0/APP1 (EXIF) segment */
  if (pos == 2u && (m == 0xe0 || m == 0xe1)) si.ins_off = pos + full_seg;

  if (m == 0xe2 && pay_len >= 4u) {
   uint32_t rd = pay_len < 8192u ? pay_len : 8192u;
   if (io_read_at(io, fin, pos + 4u, chunk, rd)) goto done;
   if (rd >= 28u && u_eq(chunk, "urn:iso:std:iso:ts:21496:-1", 28u)) {
    rc = R5_UHDR_ALREADY_HDR;
    goto done;
   }
   if (u_eq(chunk, "MPF\0", 4u)) {
    if (si.old_mpf_off || pay_len > rd || rd < 20u) goto done;
    if (!parse_existing_mpf(chunk, pay_len, &si)) {
     si.old_mpf_off = pos;
     si.old_mpf_seg_len = full_seg;
     if (si.entries[0].size > 0u && si.entries[0].size <= base_len)
      si.orig_primary_end = si.entries[0].size;
    } else goto done;
   }
  }
  pos += full_seg;
 }

 /* Ensure insertion point is <= old_mpf_off if an existing MPF was found */
 if (si.old_mpf_off && si.ins_off > si.old_mpf_off) si.ins_off = si.old_mpf_off;

 /* Keep the Sony thumbnail in its MPF slot. Physical stream order is
  * primary, gain map, preview, so two-image readers find the actual map. */
 if (si.old_mpf_off) {
  uint32_t end = si.orig_primary_end;
  uint64_t target=(uint64_t)si.old_mpf_off+8+si.entries[1].offset;
  if (si.old_mpf_count!=2 || si.entries[0].offset || end<pos+2 || end!=si.entries[0].size ||
      target<end || target>=base_len || si.entries[1].size<4 || target+si.entries[1].size!=base_len ||
      io_read_at(io,fin,end-2,mh,2) || rd16be(mh)!=0xffd9 ||
      io_read_at(io,fin,(uint32_t)target,mh,2) || rd16be(mh)!=0xffd8 ||
      io_read_at(io,fin,base_len-2,mh,2) || rd16be(mh)!=0xffd9) goto done;
  /* Preserve all private bytes in the streaming tail. Only accept the
   * aligned R5 layout observed in both field samples. */
  if (target!=end && (si.entries[0].attr!=0xa0030000u || si.entries[1].attr!=0x40010002u ||
      target!=(((uint64_t)end+4095)&~4095ULL)+53248 ||
      io_read_at(io,fin,(uint32_t)target-53248,mh,4) || !u_eq(mh,"\x55\x26\x11\x05",4))) goto done;
 }
 /* Build primary APP1 XMP (GContainer Directory) */
 char pxmp[1024], *xp = pxmp;
 xp = put_str(xp, "http://ns.adobe.com/xap/1.0/");
 *xp++ = 0;
 xp = put_str(xp, "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"r5_uhdr\">"
                  "<rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">"
                  "<rdf:Description rdf:about=\"\" "
                  "xmlns:hdrgm=\"http://ns.adobe.com/hdr-gain-map/1.0/\" "
                  "xmlns:Container=\"http://ns.google.com/photos/1.0/container/\" "
                  "xmlns:Item=\"http://ns.google.com/photos/1.0/container/item/\" "
                  "hdrgm:Version=\"1.0\"><Container:Directory><rdf:Seq>"
                  "<rdf:li rdf:parseType=\"Resource\"><Container:Item Item:Semantic=\"Primary\" Item:Mime=\"image/jpeg\"");
 xp = put_str(xp, "/></rdf:li><rdf:li rdf:parseType=\"Resource\"><Container:Item Item:Semantic=\"GainMap\" Item:Mime=\"image/jpeg\" Item:Length=\"");
 xp = put_u32(xp, gm_len);
 xp = put_str(xp, "\"/></rdf:li></rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta>");
 uint32_t pxn = (uint32_t)(xp - pxmp);

 /* Build primary APP2 ISO 21496-1 version marker (32-byte payload -> 36-byte segment) */
 uint8_t piso[32]; u_zero(piso, sizeof(piso));
 u_copy(piso, "urn:iso:std:iso:ts:21496:-1", 28u);

 uint32_t xmp_seg_len = 4u + pxn;
 uint32_t iso_seg_len = 4u + 32u;

 /* Build unified big-endian APP2 MPF segment:
  * Header: "MPF\0" (4) + TIFF "MM\0\x2a" (4) + IFD off=8 (4) + cnt=3 (2) + 3*12 (36) + next=0 (4) = 54 bytes
  * Entries: new_count * 16 bytes -> payload = 54 + new_count * 16 bytes. */
 uint32_t new_count = si.old_mpf_off ? (si.old_mpf_count + 1u) : 2u;
 uint32_t new_mpf_pay = 54u + new_count * 16u;
 uint32_t new_mpf_seg_len = 4u + new_mpf_pay;
 int32_t  mpf_delta = (int32_t)new_mpf_seg_len - (int32_t)si.old_mpf_seg_len;
 int32_t  total_hdr_delta = (int32_t)(xmp_seg_len + iso_seg_len) + mpf_delta;

 uint32_t new_primary_size = (uint32_t)((int32_t)si.orig_primary_end + total_hdr_delta);
 uint32_t new_mpf_off = si.old_mpf_off ? (si.old_mpf_off + xmp_seg_len + iso_seg_len)
                                       : (si.ins_off + xmp_seg_len + iso_seg_len);
 uint32_t new_mpf_tiff = new_mpf_off + 8u; /* 4 (FF E2 len) + 4 ("MPF\0") */
 uint32_t old_mpf_tiff = si.old_mpf_off ? (si.old_mpf_off + 8u) : 0u;
 uint32_t new_gm_abs   = new_primary_size;

 uint8_t mpf[256]; u_zero(mpf, sizeof(mpf));
 static const uint8_t mpf_hdr[54] = {
  'M','P','F',0,  'M','M',0,0x2a, 0,0,0,8,
  0,3,
  0xb0,0x00, 0,7, 0,0,0,4, '0','1','0','0',
  0xb0,0x01, 0,4, 0,0,0,1, 0,0,0,0,
  0xb0,0x02, 0,7, 0,0,0,0, 0,0,0,0x32,
  0,0,0,0
 };
 u_copy(mpf, mpf_hdr, 54u);
 wr32be(mpf + 34, new_count);
 wr32be(mpf + 42, new_count * 16u);
 /* Entry 0: Primary */
 wr32be(mpf + 54 + 0, si.old_mpf_off ? si.entries[0].attr : 0x00030000u);
 wr32be(mpf + 54 + 4, new_primary_size);
 wr32be(mpf + 54 + 8, 0u);
 wr32be(mpf + 54 + 12, si.old_mpf_off ? si.entries[0].dep : 0u);
 /* Existing secondary entries 1..old_mpf_count-1 (e.g. Sony 1616x1080 preview!) */
 for (uint32_t i = 1; i < new_count - 1u; i++) {
  uint8_t *me = mpf + 54u + i * 16u;
  uint32_t old_abs = old_mpf_tiff + si.entries[i].offset;
  uint32_t new_abs = (uint32_t)((int32_t)old_abs + total_hdr_delta);
  wr32be(me + 0, si.entries[i].attr);
  wr32be(me + 4, si.entries[i].size);
  wr32be(me + 8, new_abs + gm_len - new_mpf_tiff);
  wr32be(me + 12, si.entries[i].dep);
 }
 /* Last entry: Gain Map JPEG */
 {
  uint8_t *ge = mpf + 54u + (new_count - 1u) * 16u;
  wr32be(ge + 0, 0x00000000u);
  wr32be(ge + 4, gm_len);
  wr32be(ge + 8, new_gm_abs - new_mpf_tiff);
  wr32be(ge + 12, 0u);
 }

 /* Stream-write output JPG cleanly */
 if (io->open_wo(io->ctx, out_path, &fout)) { rc = R5_UHDR_ERR_IO; goto done; }

 /* Helper lambda-style copy loop */
 uint32_t src_pos = 0;
 uint32_t seg_ends[3] = { si.ins_off, si.old_mpf_off ? si.old_mpf_off : si.ins_off, base_len };
 /* 1. Copy [0 .. ins_off) */
 if (io->seek(io->ctx, fin, 0)) { rc = R5_UHDR_ERR_IO; goto done; }
 while (src_pos < seg_ends[0]) {
  if (!u_alive(io)) { rc = R5_UHDR_CANCELED; goto done; }
  uint32_t k = seg_ends[0] - src_pos; if (k > 65536u) k = 65536u;
  uint64_t got = 0;
  if (io->read(io->ctx, fin, chunk, k, &got) || got != k) { rc = R5_UHDR_ERR_IO; goto done; }
  if (io_write_all(io, fout, chunk, k)) { rc = R5_UHDR_ERR_IO; goto done; }
  src_pos += k;
 }
 /* 2. Write APP1(XMP) + APP2(ISO 21496-1) */
 {
  uint8_t sh[4] = { 0xff, 0xe1, 0, 0 };
  wr16be(sh + 2, (uint16_t)(pxn + 2u));
  if (io_write_all(io, fout, sh, 4) || io_write_all(io, fout, pxmp, pxn)) { rc = R5_UHDR_ERR_IO; goto done; }
  sh[1] = 0xe2; wr16be(sh + 2, 34u);
  if (io_write_all(io, fout, sh, 4) || io_write_all(io, fout, piso, 32)) { rc = R5_UHDR_ERR_IO; goto done; }
 }
 /* 3. If old MPF existed, copy [ins_off .. old_mpf_off), skip old MPF, write updated MPF;
  *    otherwise write fresh MPF right here. */
 if (si.old_mpf_off) {
  while (src_pos < si.old_mpf_off) {
   if (!u_alive(io)) { rc = R5_UHDR_CANCELED; goto done; }
   uint32_t k = si.old_mpf_off - src_pos; if (k > 65536u) k = 65536u;
   uint64_t got = 0;
   if (io->read(io->ctx, fin, chunk, k, &got) || got != k) { rc = R5_UHDR_ERR_IO; goto done; }
   if (io_write_all(io, fout, chunk, k)) { rc = R5_UHDR_ERR_IO; goto done; }
   src_pos += k;
  }
  src_pos += si.old_mpf_seg_len;
  if (io->seek(io->ctx, fin, (int64_t)src_pos)) { rc = R5_UHDR_ERR_IO; goto done; }
 }
 {
  uint8_t sh[4] = { 0xff, 0xe2, 0, 0 };
  wr16be(sh + 2, (uint16_t)(new_mpf_pay + 2u));
  if (io_write_all(io, fout, sh, 4) || io_write_all(io, fout, mpf, new_mpf_pay)) { rc = R5_UHDR_ERR_IO; goto done; }
 }
 for (unsigned stage=0;stage!=2;stage++){
  uint32_t end=stage ? base_len : si.orig_primary_end;
  while (src_pos<end) {
   if (!u_alive(io)) {rc=R5_UHDR_CANCELED;goto done;}
   uint32_t k=end-src_pos; if(k>65536u)k=65536u;
   uint64_t got=0;
   if(io->read(io->ctx,fin,chunk,k,&got)||got!=k||io_write_all(io,fout,chunk,k)){rc=R5_UHDR_ERR_IO;goto done;}
   src_pos+=k;
  }
  if(!stage && io_write_all(io,fout,gm_jpg,gm_len)){rc=R5_UHDR_ERR_IO;goto done;}
 }
 if (io->flush && io->flush(io->ctx, fout)) { rc = R5_UHDR_ERR_IO; goto done; }

 *had_mpf_out = si.old_mpf_off ? 1u : 0u;
 *out_bytes_out = new_gm_abs + gm_len + (base_len - si.orig_primary_end);
 rc = R5_UHDR_OK;

done:
 if (fout && io->close(io->ctx, fout) && rc == R5_UHDR_OK) rc = R5_UHDR_ERR_IO;
 io->close(io->ctx, fin);
 io->free(io->ctx, chunk);
 return rc;
}

/* ---------------- Top-Level Ultra HDR Pipeline ---------------- */
int r5_uhdr_process(const r5_uhdr_io *io,
                    const char *arw_path,
                    const char *jpg_path,
                    const char *out_path,
                    uint32_t max_stops_cap_milli,
                    r5_uhdr_stats *stats_out) {
 if (!io || !arw_path || !jpg_path || !out_path) return R5_UHDR_ERR_FORMAT;
 if (stats_out) u_zero(stats_out, sizeof(*stats_out));
 if (max_stops_cap_milli < 1000u) max_stops_cap_milli = 1000u;
 if (max_stops_cap_milli > 3500u) max_stops_cap_milli = 3500u;

 /* 1. Decode base SDR JPG at 1/8 (or 1/16) scale directly from DC coefficients */
 float *y_sdr = 0, *y_raw = 0;
 uint32_t jpg_w = 0, jpg_h = 0, gw = 0, gh = 0;
 int rc = decode_jpg_dc8(io, jpg_path, &y_sdr, &jpg_w, &jpg_h, &gw, &gh);
 if (rc != R5_UHDR_OK) return rc;

 /* 2. Decode paired Sony ARW (ARW2 / Uncompressed / Lossless tiled LJ92) to matching grid */
 arw_info ainfo; u_zero(&ainfo, sizeof(ainfo));
 rc = decode_arw_to_grid(io, arw_path, jpg_w, jpg_h, gw, gh, &y_raw, &ainfo);
 if (rc != R5_UHDR_OK) { io->free(io->ctx, y_sdr); return rc; }

 /* 3. Pearson correlation sanity check + O(N) 512-bin log2 histogram median midtone calibration */
 uint32_t npix = gw * gh;
 float sx = 0.0f, sy = 0.0f, sxx = 0.0f, syy = 0.0f, sxy = 0.0f;
 uint32_t nsamp = 0, rcnt = 0;
 uint32_t rhist[512]; u_zero(rhist, sizeof(rhist));
 /* log2(s/r) mapped to [-4.0, +12.0] -> 512 bins (step = 1/32 stop) */
 for (uint32_t i = 0; i < npix; i += 2u) {
  float s = y_sdr[i], r = y_raw[i];
  sx += s; sy += r; sxx += s * s; syy += r * r; sxy += s * r;
  nsamp++;
  if (s >= 0.12f && s <= 0.45f && r > 1e-4f) {
   float lr = fast_log2f(s / r);
   int bin = (int)((lr + 4.0f) * 32.0f);
   bin = clamp_i(bin, 0, 511);
   rhist[bin]++; rcnt++;
  }
 }
 float fn = (float)nsamp;
 float vx = fn * sxx - sx * sx, vy = fn * syy - sy * sy;
 float corr = (vx > 1e-9f && vy > 1e-9f) ? ((fn * sxy - sx * sy) / fast_sqrtf(vx * vy)) : 0.0f;
 if (stats_out) {
  stats_out->raw_w = ainfo.raw_w; stats_out->raw_h = ainfo.raw_h; stats_out->raw_comp = ainfo.compression;
  stats_out->jpg_w = jpg_w; stats_out->jpg_h = jpg_h; stats_out->gm_w = gw; stats_out->gm_h = gh;
  stats_out->corr_milli = (int32_t)(corr * 1000.0f);
 }
 if (corr < 0.72f) {
  io->free(io->ctx, y_sdr); io->free(io->ctx, y_raw);
  return R5_UHDR_SKIP_LOW_CORR;
 }

 float gain_scale = 4.0f;
 if (rcnt > 0u) {
  uint32_t half = rcnt >> 1, acc = 0, med_bin = 192u;
  for (uint32_t b = 0; b < 512u; b++) { acc += rhist[b]; if (acc >= half) { med_bin = b; break; } }
  /* Convert log2 bin back to linear scale via fast exp2: 2^(x) */
  float lr = ((float)med_bin + 0.5f) * (1.0f / 32.0f) - 4.0f;
  int ei = (int)(lr >= 0.0f ? lr : (lr - 1.0f));
  float ef = lr - (float)ei;
  /* 2^ef on [0,1): 1 + ef*(0.693147 + ef*(0.240226 + ef*0.055504 + ef*0.01112)) */
  float p2f = 1.0f + ef * (0.6931472f + ef * (0.2402265f + ef * (0.0555041f + ef * 0.0111222f)));
  union { float f; uint32_t u; } sc;
  sc.u = (uint32_t)((ei + 127) << 23);
  gain_scale = sc.f * p2f;
 }

 /* 4. Compute smooth log2 highlight gain map in-place in y_sdr, reuse y_raw as blur scratch */
 float *log_gain = y_sdr;
 float *tmp_blur = y_raw;
 const float eps = 1.0f / 64.0f;
 for (uint32_t i = 0; i < npix; i++) {
  float hdr_y = y_raw[i] * gain_scale;
  float sdr_y = y_sdr[i];
  float g = fast_log2f((hdr_y + eps) / (sdr_y + eps));
  if (g < 0.0f) g = 0.0f;
  float w_hi = (sdr_y - 0.35f) * (1.0f / 0.35f);
  if (w_hi < 0.0f) w_hi = 0.0f;
  if (w_hi > 1.0f) w_hi = 1.0f;
  log_gain[i] = g * w_hi;
  /* Scale recovered log gain as well as its cap for weaker highlight scenes. */
  if (max_stops_cap_milli != 2000u)
   log_gain[i] *= (float)max_stops_cap_milli * (1.0f / 2000.0f);
 }
 box_blur(log_gain, tmp_blur, gw, gh, 2);
 box_blur(log_gain, tmp_blur, gw, gh, 2);
 io->free(io->ctx, tmp_blur); y_raw = 0;

 /* O(N) 1024-bin histogram for 99.95th percentile headroom in [0, 4.0] stops */
 uint32_t ghist[1024]; u_zero(ghist, sizeof(ghist));
 for (uint32_t i = 0; i < npix; i++) {
  int b = clamp_i((int)(log_gain[i] * 256.0f), 0, 1023);
  ghist[b]++;
 }
 uint32_t target = (uint32_t)((uint64_t)npix * 9995u / 10000u);
 uint32_t acc = 0, pbin = 256u;
 for (uint32_t b = 0; b < 1024u; b++) { acc += ghist[b]; if (acc >= target) { pbin = b; break; } }
 float p99 = ((float)pbin + 0.5f) * (1.0f / 256.0f);
 float max_cap = (float)max_stops_cap_milli * 0.001f;
 float max_stops = p99 < 1.0f ? 1.0f : (p99 > max_cap ? max_cap : p99);
 uint32_t max_stops_1e6 = (uint32_t)(max_stops * 1000000.0f + 0.5f);

 uint8_t *gm8 = (uint8_t *)io->alloc(io->ctx, npix);
 if (!gm8) { io->free(io->ctx, log_gain); return R5_UHDR_ERR_NOMEM; }
 float inv_max = 255.0f / max_stops;
 uint32_t boosted = 0;
 for (uint32_t i = 0; i < npix; i++) {
  float v = log_gain[i] * inv_max;
  int q = clamp_i((int)(v + 0.5f), 0, 255);
  if (q > 8) boosted++;
  gm8[i] = (uint8_t)q;
 }
 io->free(io->ctx, log_gain); y_sdr = 0;

 /* 5. Encode secondary grayscale Gain Map JPEG */
 uint32_t gm_len = 0;
 uint8_t *gm_jpg = encode_gainmap_jpeg(io, gm8, gw, gh, max_stops_1e6, &gm_len);
 io->free(io->ctx, gm8);
 if (!gm_jpg) return R5_UHDR_ERR_NOMEM;

 /* 6. Stream-splice into output JPG (preserving Sony MPF preview if present!) */
 uint32_t had_mpf = 0, out_bytes = 0;
 rc = splice_ultrahdr_jpg(io, jpg_path, out_path, gm_jpg, gm_len, &had_mpf, &out_bytes);
 io->free(io->ctx, gm_jpg);
 if (rc != R5_UHDR_OK) return rc;

 if (stats_out) {
  stats_out->gm_bytes = gm_len;
  stats_out->out_bytes = out_bytes;
  stats_out->had_mpf = had_mpf;
  stats_out->headroom_milli = max_stops_1e6 / 1000u;
  stats_out->boosted_permille = (uint32_t)((uint64_t)boosted * 1000u / npix);
 }
 return R5_UHDR_OK;
}
