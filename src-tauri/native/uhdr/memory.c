// No filesystem callbacks. Rust supplies two immutable snapshots and a bounded output.
#include "r5_uhdr_engine.h"
#include <stdlib.h>
#include <string.h>

typedef struct { const uint8_t *data; size_t size, pos; } reader;
typedef struct { reader in[2]; uint8_t *dst; size_t capacity, used; } buffers;

static int open_input(void *ctx, const char *name, uint64_t *id) {
    *id = (*name == 'R') ? 0 : 1;
    ((buffers *)ctx)->in[*id].pos = 0;
    return 0;
}
static int open_output(void *ctx, const char *name, uint64_t *id) {
    (void)ctx; (void)name; *id = 2; return 0;
}
static int read_bytes(void *ctx, uint64_t id, void *dst, uint64_t n, uint64_t *got) {
    if (id > 1) return -1;
    reader *r = &((buffers *)ctx)->in[id];
    if (n > r->size - r->pos) n = r->size - r->pos;
    memcpy(dst, r->data + r->pos, (size_t)n);
    *got = n; r->pos += (size_t)n;
    return 0;
}
static int seek_input(void *ctx, uint64_t id, int64_t off) {
    if (id > 1 || off < 0) return -1;
    reader *r = &((buffers *)ctx)->in[id];
    if ((uint64_t)off > r->size) return -1;
    r->pos = (size_t)off; return 0;
}
static int write_bytes(void *ctx, uint64_t id, const void *src, uint64_t n) {
    buffers *b = ctx;
    if (id != 2 || n > b->capacity - b->used) return -1;
    memcpy(b->dst + b->used, src, (size_t)n);
    b->used += (size_t)n; return 0;
}
static int noop(void *ctx, uint64_t id) { (void)ctx; (void)id; return 0; }
static void *allocate(void *ctx, size_t n) { (void)ctx; return n <= (32u<<20) ? calloc(1,n) : NULL; }
static void discard(void *ctx, void *p) { (void)ctx; free(p); }
int alphadrop_encode(const uint8_t *raw, size_t rn, const uint8_t *jpg, size_t jn,
                     uint8_t *out, size_t capacity, size_t *used, uint32_t cap) {
    buffers b = {{{raw,rn,0},{jpg,jn,0}},out,capacity,0};
    r5_uhdr_io io = {&b,open_input,open_output,read_bytes,write_bytes,seek_input,
                     noop,noop,allocate,discard,NULL,jn};
    int rc = r5_uhdr_process(&io,"R","J","O",cap,NULL);
    *used = b.used;
    return rc;
}
