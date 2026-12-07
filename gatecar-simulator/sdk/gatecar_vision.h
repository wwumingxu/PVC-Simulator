#ifndef GATECAR_VISION_V1_H
#define GATECAR_VISION_V1_H
#include "gatecar_api.h"
/* Optional read-only diagnostic hook. Coordinates are in the delivered sensor
   frame (80x60 for v1, optionally 160x120 for IPM). Does not change ABI v1. */
#define GATECAR_PATH_CAP 112
typedef struct {
    uint8_t count;
    uint8_t xy[GATECAR_PATH_CAP][2];
} GateCarPathV1;
typedef struct {
    uint8_t element, phase, raw_element; /* 0 unknown,1 ordinary,2/3 L/R bend,
        4/5 cross/diagonal,6/7 L/R ring,8 lost,9 tangent loop,10 crossing loop,11 ring candidate,
        12/13 figure-eight lobe to the entering driver's left/right, 14 measured incline */
    GateCarPathV1 left,right,middle;
} GateCarVisionV1;
/* Optional, independent of the three path buffers above. Pixel coordinates
   in the same sensor frame; top/bottom are inclusive display guides. */
typedef struct {
    int32_t x, y, top, bottom;
} GateCarLookaheadV1;
#ifdef __cplusplus
extern "C" {
#endif
GATECAR_EXPORT void gatecar_vision_v1(GateCarVisionV1 *out);
/* Returns 1 only when this frame has a steering target. */
GATECAR_EXPORT int gatecar_lookahead_v1(GateCarLookaheadV1 *out);
#ifdef __cplusplus
}
#endif
#endif
