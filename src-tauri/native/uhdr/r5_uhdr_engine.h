#ifndef R5_UHDR_ENGINE_H
#define R5_UHDR_ENGINE_H
#include <stdint.h>
#include <stddef.h>

enum {
 R5_UHDR_OK = 0,
 R5_UHDR_ALREADY_HDR = 1,
 R5_UHDR_SKIP_UNSUPPORTED_RAW = 2,
 R5_UHDR_SKIP_LOW_CORR = 3,
 R5_UHDR_CANCELED = 4,
 R5_UHDR_ERR_IO = -1,
 R5_UHDR_ERR_FORMAT = -2,
 R5_UHDR_ERR_NOMEM = -3
};

typedef struct {
 void *ctx;
 int (*open_ro)(void *ctx, const char *path, uint64_t *handle);
 int (*open_wo)(void *ctx, const char *path, uint64_t *handle);
 int (*read)(void *ctx, uint64_t handle, void *buf, uint64_t len, uint64_t *got);
 int (*write)(void *ctx, uint64_t handle, const void *buf, uint64_t len);
 int (*seek)(void *ctx, uint64_t handle, int64_t offset);
 int (*flush)(void *ctx, uint64_t handle);
 int (*close)(void *ctx, uint64_t handle);
 void *(*alloc)(void *ctx, size_t bytes);
 void (*free)(void *ctx, void *ptr);
 int (*alive)(void *ctx);
 uint64_t expected_size;
} r5_uhdr_io;

typedef struct {
 uint32_t raw_w, raw_h, raw_comp;
 uint32_t jpg_w, jpg_h, gm_w, gm_h;
 uint32_t gm_bytes, out_bytes, had_mpf;
 int32_t  corr_milli;       /* Pearson correlation * 1000 */
 uint32_t headroom_milli;   /* Applied max_stops * 1000 */
 uint32_t boosted_permille; /* Boosted highlight area * 1000 */
} r5_uhdr_stats;

/* Process one (ARW, base SDR JPG) pair into a lossless ISO 21496-1 + XMP Ultra HDR JPG.
 * max_stops_cap_milli: e.g. 1500 (Natural +1.5EV), 2000 (Standard +2.0EV), 3000 (Strong +3.0EV).
 * Uses < 4 MiB RAM, zero external codec/math libraries, preserves original JPG scan & Sony MPF preview. */
int r5_uhdr_process(const r5_uhdr_io *io,
                    const char *arw_path,
                    const char *jpg_path,
                    const char *out_path,
                    uint32_t max_stops_cap_milli,
                    r5_uhdr_stats *stats_out);

#endif
