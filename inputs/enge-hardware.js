/* eNGE 3c154d8c429fca39eb9295104c922c9b803a2823

MIT License

Copyright (c) 2021 Rene Kootstra

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
const makeShaders = () => {

  return {
    pixel: `#version 300 es
    precision highp float;
    precision highp int;

    in vec3 a_position;
    in vec2 a_texcoord;
    in vec4 a_color;
    in vec4 a_twin;
    in float a_tmode;
    in float a_clut;
    in float a_flags;
    in vec4 a_uvLimits;

    out vec2 v_vramCoord;
    out vec3 v_color;
    out vec2 v_pixelCoord;
    flat out uint v_textureMode;
    flat out ivec2 v_texturePage;
    flat out uint packetId;
    flat out ivec2 clut;
    // VRAM render scale (4 or 8)
    uniform int u_scale;
    flat out ivec4 twin;
    flat out uint v_flags;
    flat out vec4 v_uvLimits;

    void main() {
      gl_Position = vec4(a_position, 1.0);
      gl_Position.x = (gl_Position.x - 512.0) / +512.0;
      gl_Position.y = (gl_Position.y - 256.0) / +256.0;
      // primitive id k -> window depth exactly k / 65535, i.e. depth value k
      // in the 16-bit buffer; id / 32768 put every id on a .5 rounding
      // boundary so neighbouring ids could get equal depth
      gl_Position.z = (a_position.z * 2.0 / 65535.0) - 1.0;

      v_vramCoord = a_texcoord; // texture is 4096x2048
      v_pixelCoord = a_position.xy;
      //v_color = vec4(a_color.rgb, 1.0);
      v_textureMode = uint(mod(a_tmode, 4.0));
      float tpx = mod(floor(a_tmode / 4.0), 16.0);
      float tpy = mod(floor(a_tmode / 64.0), 2.0);
      v_texturePage = ivec2(int(tpx) * 64 * u_scale, int(tpy) * 256 * u_scale);
      packetId = uint(a_color.a * 255.0);
      v_color = 4u == (packetId & 4u) ? 0u == (packetId & 1u) ? a_color.rgb / vec3(0.5, 0.5, 0.5) : vec3(1.0,1.0,1.0) : a_color.rgb;

      float cx = mod(floor(a_clut / 1.0), 64.0) * 16.0;
      float cy = mod(floor(a_clut / 64.0), 512.0);
      clut = ivec2(int(cx), int(cy));
      twin = ivec4(a_twin);
      v_flags = uint(a_flags);
      v_uvLimits = a_uvLimits;
    }
  `,
    videoram: `#version 300 es
    precision highp float;
    precision highp int;

    uniform highp usampler2D u_texture;
    // VRAM render scale (4 or 8) and its log2: compiled in as constants
    // (VRAM_SCALE_SHIFT), so the texel address maths folds
#ifdef VRAM_SCALE_SHIFT
#define u_scaleShift VRAM_SCALE_SHIFT
#define u_scale (1 << VRAM_SCALE_SHIFT)
#else
    uniform int u_scale;
    uniform int u_scaleShift;
#endif
    // GP0(E6h) bit 0: force VRAM bit 15 on every pixel drawn
    uniform bool u_setMask;
    // sample 15-bit textures at the 4x resolution they were rendered at, so
    // render-to-texture effects keep their detail (palette textures hold
    // indices and stay native)
    uniform bool u_fullResTextures;
    // texture filter for polygons and for sprites (rectangles):
    // 0 nearest, 1 bilinear, 2 sharp bilinear, 3 xBR, 4 MMPX, 5 bicubic
    uniform int u_textureFilter;
    uniform int u_spriteFilter;

    in vec2 v_vramCoord;
    in vec3 v_color;
    in vec2 v_pixelCoord;
    flat in uint v_textureMode;
    flat in ivec2 v_texturePage;
    flat in uint packetId;
    flat in ivec2 clut;
    flat in ivec4 twin;
    flat in uint v_flags;
    flat in vec4 v_uvLimits;

    out vec4 outColor;

    // The PAL wide pass samples textures from the original PSX VRAM snapshot.
    uint vramWord(ivec2 coord) {
      return texelFetch(u_texture, coord & ivec2(1023, 511), 0).r;
    }

    vec4 unpackColor(uint word) {
      uvec3 rgb = (uvec3(word, word >> 5u, word >> 10u) & 31u) << 3u;
      return vec4(vec3(rgb) / 255.0, (word & 0x8000u) == 0u ? 0.0 : 1.0);
    }

    vec4 vram16Bit(int tx, int ty) {
      return unpackColor(vramWord((v_texturePage >> u_scaleShift) + ivec2(tx, ty)));
    }

    vec4 vram16BitFull(ivec2 texel, ivec2 subpixel) {
      return vram16Bit(texel.x, texel.y);
    }

    ivec2 textureWindow(ivec2 t) {
      return ivec2(((t.x & 255) & ~twin.x) | (twin.z & twin.x),
                   ((t.y & 255) & ~twin.y) | (twin.a & twin.y));
    }

    vec4 vram8bit(int tx, int ty) {
      uint packedWord = vramWord((v_texturePage >> u_scaleShift) + ivec2(tx >> 1, ty));
      int index = int((packedWord >> uint((tx & 1) * 8)) & 255u);
      return unpackColor(vramWord(clut + ivec2(index, 0)));
    }

    vec4 vram4bit(int tx, int ty) {
      uint packedWord = vramWord((v_texturePage >> u_scaleShift) + ivec2(tx >> 2, ty));
      int index = int((packedWord >> uint((tx & 3) * 4)) & 15u);
      return unpackColor(vramWord(clut + ivec2(index, 0)));
    }

    // one texel through texture window, depth and CLUT; in 4x sub-texel
    // units for direct textures at full resolution
    vec4 fetchTexel(ivec2 q, bool sub) {
      if (sub) return vram16BitFull(textureWindow(q >> u_scaleShift), q & (u_scale - 1));
      ivec2 t = textureWindow(q);
      if (v_textureMode == 0u) return vram4bit(t.x, t.y);
      if (v_textureMode == 1u) return vram8bit(t.x, t.y);
      return vram16Bit(t.x, t.y);
    }

#ifdef TEXTURE_FILTERS
    // Each filter is only compiled into the program variants that use it
    // (FILTER_* defines, chosen from the settings), so the shader stays small:
    // a large shader with every filter costs registers and speed even where
    // its branches are not taken.

#ifdef FILTER_BILINEAR
    // Bilinear (filter 1) or sharp bilinear (filter 2) with binary alpha, as
    // DuckStation's BinAlpha filters: transparent texels (0000h) are left out
    // and the colour renormalised, coverage below one half is transparent.
    // Samples are clamped to the primitive's texels (v_uvLimits). Returns the
    // colour with a = semi-transparency (bit 15), coverage in ialpha.
    vec4 filteredTexel(int texFilter, out float ialpha) {
      bool sub = v_textureMode >= 2u && u_fullResTextures;
      float s = sub ? float(u_scale) : 1.0;
      vec2 c = v_vramCoord * s;
      vec2 lo = v_uvLimits.xy * s, hi = v_uvLimits.zw * s + (s - 1.0);

      vec2 offset = fract(c) - 0.5;
      vec2 dir = sign(offset);
      ivec2 q00 = ivec2(floor(clamp(c, lo, hi)));
      ivec2 q11 = ivec2(floor(clamp(c + dir, lo, hi)));
      vec4 s00 = fetchTexel(q00, sub);
      vec4 s10 = fetchTexel(ivec2(q11.x, q00.y), sub);
      vec4 s01 = fetchTexel(ivec2(q00.x, q11.y), sub);
      vec4 s11 = fetchTexel(q11, sub);

      float a00 = s00 == vec4(0.0) ? 0.0 : 1.0;
      float a10 = s10 == vec4(0.0) ? 0.0 : 1.0;
      float a01 = s01 == vec4(0.0) ? 0.0 : 1.0;
      float a11 = s11 == vec4(0.0) ? 0.0 : 1.0;

      vec2 weights = abs(offset);
      if (texFilter == 2) {
        // keep the middle of each texel sharp; blend over one output pixel
        // (1/scale texel, one sub-texel at full resolution)
        float width = sub ? 1.0 : 1.0 / float(u_scale);
        weights = clamp((weights - (0.5 - width * 0.5)) / width, 0.0, 1.0);
      }

      vec4 texcol = mix(mix(s00, s10, weights.x), mix(s01, s11, weights.x), weights.y);
      ialpha = mix(mix(a00, a10, weights.x), mix(a01, a11, weights.x), weights.y);
      if (ialpha > 0.0) texcol.rgb /= ialpha;
      texcol.a = texcol.a >= 0.5 ? 1.0 : 0.0;
      return texcol;
    }
#endif

#ifdef FILTER_BICUBIC
    // Bicubic (filter 5): Catmull-Rom over 4x4 texels, clamped to the primitive's
    // texels like the bilinear filters. Colour is weighted by coverage so
    // transparent texels (0000h) don't darken edges, then clamped to the range
    // of the 2x2 nearest opaque texels to remove Catmull-Rom's ringing.
    // Coverage and bit 15 come from the 2x2 nearest texels, as in bilinear, so
    // sprite outlines match the bilinear filter.
    vec4 catmullRom(float t) {
      float t2 = t * t, t3 = t2 * t;
      return vec4(-0.5 * t3 + t2 - 0.5 * t,
                   1.5 * t3 - 2.5 * t2 + 1.0,
                  -1.5 * t3 + 2.0 * t2 + 0.5 * t,
                   0.5 * t3 - 0.5 * t2);
    }
    vec4 bicubicTexel(out float ialpha) {
      bool sub = v_textureMode >= 2u && u_fullResTextures;
      float s = sub ? float(u_scale) : 1.0;
      vec2 c = v_vramCoord * s;
      ivec2 lo = ivec2(v_uvLimits.xy * s), hi = ivec2(v_uvLimits.zw * s + (s - 1.0));

      vec2 t = c - 0.5;
      ivec2 i = ivec2(floor(t));
      vec2 f = t - floor(t);
      vec4 wx = catmullRom(f.x), wy = catmullRom(f.y);

      vec3 sum = vec3(0.0);
      float wsum = 0.0;
      vec3 cmin = vec3(1.0), cmax = vec3(0.0);
      vec4 near = vec4(0.0);   // 2x2 bilinear: colour (premultiplied), coverage
      float nearStp = 0.0;
      for (int y = 0; y < 4; ++y) {
        for (int x = 0; x < 4; ++x) {
          vec4 texel = fetchTexel(clamp(i + ivec2(x - 1, y - 1), lo, hi), sub);
          float cov = texel == vec4(0.0) ? 0.0 : 1.0;
          float w = wx[x] * wy[y];
          sum += w * cov * texel.rgb;
          wsum += w * cov;
          if ((x == 1 || x == 2) && (y == 1 || y == 2)) {
            float bw = (x == 1 ? 1.0 - f.x : f.x) * (y == 1 ? 1.0 - f.y : f.y);
            near += bw * vec4(cov * texel.rgb, cov);
            nearStp += bw * texel.a;
            if (cov > 0.0) { cmin = min(cmin, texel.rgb); cmax = max(cmax, texel.rgb); }
          }
        }
      }

      ialpha = near.w;
      vec3 rgb = wsum > 0.25 ? sum / wsum : (near.w > 0.0 ? near.rgb / near.w : vec3(0.0));
      if (near.w > 0.0) rgb = clamp(rgb, cmin, cmax);
      return vec4(rgb, nearStp >= 0.5 ? 1.0 : 0.0);
    }
#endif

#ifdef FILTER_XBR
    /*
       Hyllian's xBR-lv2 Shader

       Copyright (C) 2011-2016 Hyllian - sergiogdb@gmail.com

       Permission is hereby granted, free of charge, to any person obtaining a copy
       of this software and associated documentation files (the "Software"), to deal
       in the Software without restriction, including without limitation the rights
       to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
       copies of the Software, and to permit persons to whom the Software is
       furnished to do so, subject to the following conditions:

       The above copyright notice and this permission notice shall be included in
       all copies or substantial portions of the Software.

       THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
       IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
       FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
       AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
       LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
       OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
       THE SOFTWARE.

       Incorporates some of the ideas from SABR shader. Thanks to Joshua Street.

       Adapted for enge-js from libretro glsl-shaders xbr/shaders/xbr-lv2.glsl
       (CORNER_C, SMOOTH_TIPS, default parameters): texels are fetched through
       the texture window and CLUT and clamped to the primitive's UV limits;
       the blend width follows the actual magnification instead of a fixed
       XBR_SCALE; transparent texels (0000h) count as a distinct colour for
       edge detection and their coverage is blended alongside the colour.
    */
    float xbrLuma(vec4 t) {
      return t == vec4(0.0) ? -1000.0 : dot(t.rgb, vec3(14.352, 28.176, 5.472));
    }
    vec4 xbrDf(vec4 a, vec4 b) { return abs(a - b); }
    vec4 xbrDiff(vec4 a, vec4 b) { return vec4(notEqual(a, b)); }
    vec4 xbrEq(vec4 a, vec4 b) { return step(xbrDf(a, b), vec4(15.0)); }
    vec4 xbrNeq(vec4 a, vec4 b) { return vec4(1.0) - xbrEq(a, b); }
    vec4 xbrWd(vec4 a, vec4 b, vec4 c, vec4 d, vec4 e, vec4 f, vec4 g, vec4 h) {
      return xbrDf(a, b) + xbrDf(a, c) + xbrDf(d, e) + xbrDf(d, f) + 4.0 * xbrDf(g, h);
    }
    // texel as colour with coverage in w (transparent texels are all zero)
    vec4 xbrCov(vec4 t) { return t == vec4(0.0) ? vec4(0.0) : vec4(t.rgb, 1.0); }

    // xBR at the current sub-texel position; delta1 is the width of one output
    // pixel in texels. Returns the colour with a = bit 15, coverage in ialpha.
    vec4 xbrTexel(float delta1, out float ialpha) {
      bool sub = v_textureMode >= 2u && u_fullResTextures;
      float s = sub ? float(u_scale) : 1.0;
      vec2 uv = v_vramCoord * s;
      ivec2 lo = ivec2(v_uvLimits.xy * s), hi = ivec2(v_uvLimits.zw * s + (s - 1.0));
      ivec2 q = ivec2(floor(uv));
      vec2 fp = fract(uv);

#define XT(dx, dy) fetchTexel(clamp(q + ivec2(dx, dy), lo, hi), sub)
      vec4 A1 = XT(-1, -2), B1 = XT(0, -2), C1 = XT(1, -2);
      vec4 A  = XT(-1, -1), B  = XT(0, -1), C  = XT(1, -1);
      vec4 D  = XT(-1,  0), E  = XT(0,  0), F  = XT(1,  0);
      vec4 G  = XT(-1,  1), H  = XT(0,  1), I  = XT(1,  1);
      vec4 G5 = XT(-1,  2), H5 = XT(0,  2), I5 = XT(1,  2);
      vec4 A0 = XT(-2, -1), D0 = XT(-2, 0), G0 = XT(-2, 1);
      vec4 C4 = XT( 2, -1), F4 = XT( 2, 0), I4 = XT( 2, 1);
#undef XT

      vec4 b  = vec4(xbrLuma(B), xbrLuma(D), xbrLuma(H), xbrLuma(F));
      vec4 c  = vec4(xbrLuma(C), xbrLuma(A), xbrLuma(G), xbrLuma(I));
      vec4 d  = b.yzwx;
      vec4 e  = vec4(xbrLuma(E));
      vec4 f  = b.wxyz;
      vec4 g  = c.zwxy;
      vec4 h  = b.zwxy;
      vec4 i  = c.wxyz;
      vec4 i4 = vec4(xbrLuma(I4), xbrLuma(C1), xbrLuma(A0), xbrLuma(G5));
      vec4 i5 = vec4(xbrLuma(I5), xbrLuma(C4), xbrLuma(A1), xbrLuma(G0));
      vec4 h5 = vec4(xbrLuma(H5), xbrLuma(F4), xbrLuma(B1), xbrLuma(D0));
      vec4 f4 = h5.yzwx;

      const vec4 Ao = vec4( 1.0, -1.0, -1.0,  1.0);
      const vec4 Bo = vec4( 1.0,  1.0, -1.0, -1.0);
      const vec4 Co = vec4( 1.5,  0.5, -0.5,  0.5);
      const vec4 Ax = vec4( 1.0, -1.0, -1.0,  1.0);
      const vec4 Bx = vec4( 0.5,  2.0, -0.5, -2.0);
      const vec4 Cx = vec4( 1.0,  1.0, -0.5,  0.0);
      const vec4 Ay = vec4( 1.0, -1.0, -1.0,  1.0);
      const vec4 By = vec4( 2.0,  0.5, -2.0, -0.5);
      const vec4 Cy = vec4( 2.0,  0.0, -1.0,  0.5);
      const vec4 Ci = vec4(0.25);

      vec4 delta   = vec4(delta1);
      vec4 delta_l = vec4(0.5 * delta1, delta1, 0.5 * delta1, delta1);
      vec4 delta_u = delta_l.yxwz;

      // these inequations define the line below which interpolation occurs
      vec4 fx   = Ao * fp.y + Bo * fp.x;
      vec4 fx_l = Ax * fp.y + Bx * fp.x;
      vec4 fx_u = Ay * fp.y + By * fp.x;

      vec4 irlv0 = xbrDiff(e, f) * xbrDiff(e, h);
      vec4 irlv1 = irlv0 * (xbrNeq(f, b) * xbrNeq(f, c) + xbrNeq(h, d) * xbrNeq(h, g)
        + xbrEq(e, i) * (xbrNeq(f, f4) * xbrNeq(f, i4) + xbrNeq(h, h5) * xbrNeq(h, i5))
        + xbrEq(e, g) + xbrEq(e, c));
      vec4 irlv2l = xbrDiff(e, g) * xbrDiff(d, g);
      vec4 irlv2u = xbrDiff(e, c) * xbrDiff(b, c);

      vec4 fx45i = clamp((fx   + delta   - Co - Ci) / (2.0 * delta  ), 0.0, 1.0);
      vec4 fx45  = clamp((fx   + delta   - Co     ) / (2.0 * delta  ), 0.0, 1.0);
      vec4 fx30  = clamp((fx_l + delta_l - Cx     ) / (2.0 * delta_l), 0.0, 1.0);
      vec4 fx60  = clamp((fx_u + delta_u - Cy     ) / (2.0 * delta_u), 0.0, 1.0);

      vec4 wd1 = xbrWd(e, c,  g, i, h5, f4, h, f);
      vec4 wd2 = xbrWd(h, d, i5, f, i4,  b, e, i);

      vec4 edri  = step(wd1, wd2) * irlv0;
      vec4 edr   = step(wd1 + vec4(0.1), wd2) * step(vec4(0.5), irlv1);
      vec4 edr_l = step(2.0 * xbrDf(f, g), xbrDf(h, c)) * irlv2l * edr;
      vec4 edr_u = step(2.0 * xbrDf(h, c), xbrDf(f, g)) * irlv2u * edr;

      fx45  = edr   * fx45;
      fx30  = edr_l * fx30;
      fx60  = edr_u * fx60;
      fx45i = edri  * fx45i;

      vec4 px = step(xbrDf(e, f), xbrDf(e, h));
      vec4 maximos = max(max(fx30, fx60), max(fx45, fx45i));

      // blend colour + coverage (w) and bit 15 with the same weights
      vec4 cE = xbrCov(E), cF = xbrCov(F), cH = xbrCov(H), cB = xbrCov(B), cD = xbrCov(D);
      vec4 res1 = cE;
      res1 = mix(res1, mix(cH, cF, px.x), maximos.x);
      res1 = mix(res1, mix(cB, cD, px.z), maximos.z);
      vec4 res2 = cE;
      res2 = mix(res2, mix(cF, cB, px.y), maximos.y);
      res2 = mix(res2, mix(cD, cH, px.w), maximos.w);
      float s1 = E.a;
      s1 = mix(s1, mix(H.a, F.a, px.x), maximos.x);
      s1 = mix(s1, mix(B.a, D.a, px.z), maximos.z);
      float s2 = E.a;
      s2 = mix(s2, mix(F.a, B.a, px.y), maximos.y);
      s2 = mix(s2, mix(D.a, H.a, px.w), maximos.w);

      vec3 d1 = abs(cE.rgb - res1.rgb), d2 = abs(cE.rgb - res2.rgb);
      float pick = step(d1.r + d1.g + d1.b, d2.r + d2.g + d2.b);
      vec4 res = mix(res1, res2, pick);
      float stp = mix(s1, s2, pick);

      ialpha = res.w;
      vec4 texcol = vec4(ialpha > 0.0 ? res.rgb / ialpha : res.rgb, stp >= 0.5 ? 1.0 : 0.0);
      return texcol;
    }
#endif

#ifdef FILTER_MMPX
    // MMPX
    // by Morgan McGuire and Mara Gagiu
    // https://casual-effects.com/research/McGuire2021PixelArt/
    // License: MIT
    // adapted for slang by hunterk
    //
    // Adapted for enge-js from libretro slang-shaders
    // edge-smoothing/scalenx/shaders/mmpx.slang: texels are fetched through
    // the texture window and CLUT and clamped to the primitive's UV limits,
    // and compared as whole texels, so transparent 0000h differs from opaque
    // black. Each texel is split into the 2x2 MMPX output and the quadrant
    // under the sample is used; a transparent result is not drawn.
    float mmpxLuma(vec4 c) { return dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)); }
    bool mSame(vec4 a, vec4 b) { return a == b; }
    bool mNot(vec4 a, vec4 b) { return a != b; }
    bool mAll2(vec4 b, vec4 a0, vec4 a1) { return b == a0 && b == a1; }
    bool mAll3(vec4 b, vec4 a0, vec4 a1, vec4 a2) { return b == a0 && b == a1 && b == a2; }
    bool mAll4(vec4 b, vec4 a0, vec4 a1, vec4 a2, vec4 a3) { return b == a0 && b == a1 && b == a2 && b == a3; }
    bool mAny3(vec4 b, vec4 a0, vec4 a1, vec4 a2) { return b == a0 || b == a1 || b == a2; }
    bool mNone2(vec4 b, vec4 a0, vec4 a1) { return b != a0 && b != a1; }
    bool mNone4(vec4 b, vec4 a0, vec4 a1, vec4 a2, vec4 a3) { return b != a0 && b != a1 && b != a2 && b != a3; }

    vec4 mmpxTexel() {
      bool sub = v_textureMode >= 2u && u_fullResTextures;
      float s = sub ? float(u_scale) : 1.0;
      vec2 uv = v_vramCoord * s;
      ivec2 lo = ivec2(v_uvLimits.xy * s), hi = ivec2(v_uvLimits.zw * s + (s - 1.0));
      ivec2 q = ivec2(floor(uv));
#define src(dx, dy) fetchTexel(clamp(q + ivec2(dx, dy), lo, hi), sub)

      // current texel and the central 3x3 grid
      vec4 E = src(0, 0);
      vec4 A = src(-1, -1), B = src(0, -1), C = src(1, -1);
      vec4 D = src(-1,  0),                 F = src(1,  0);
      vec4 G = src(-1,  1), H = src(0,  1), I = src(1,  1);

      // default to nearest
      vec4 J = E, K = E, L = E, M = E;

      // constant 3x3 centres stay nearest
      if (!(E == A && E == B && E == C && E == D && E == F && E == G && E == H && E == I)) {
        // tips of the diamond pattern
        vec4 P = src(0, -2), Q = src(-2, 0), R = src(2, 0), S = src(0, 2);

        float Bl = mmpxLuma(B), Dl = mmpxLuma(D), El = mmpxLuma(E), Fl = mmpxLuma(F), Hl = mmpxLuma(H);

        // round some corners and fill in 1:1 slopes, but preserve sharp right angles
        if ((mSame(D,B) && mNot(D,H) && mNot(D,F)) && ((El>=Dl) || mSame(E,A)) && mAny3(E,A,C,G) && ((El<Dl) || mNot(A,D) || mNot(E,P) || mNot(E,Q))) J=D;
        if ((mSame(B,F) && mNot(B,D) && mNot(B,H)) && ((El>=Bl) || mSame(E,C)) && mAny3(E,A,C,I) && ((El<Bl) || mNot(C,B) || mNot(E,P) || mNot(E,R))) K=B;
        if ((mSame(H,D) && mNot(H,F) && mNot(H,B)) && ((El>=Hl) || mSame(E,G)) && mAny3(E,A,G,I) && ((El<Hl) || mNot(G,H) || mNot(E,S) || mNot(E,Q))) L=H;
        if ((mSame(F,H) && mNot(F,B) && mNot(F,D)) && ((El>=Fl) || mSame(E,I)) && mAny3(E,C,G,I) && ((El<Fl) || mNot(I,H) || mNot(E,R) || mNot(E,S))) M=F;

        // clean up disconnected line intersections
        if ((mNot(E,F) && mAll4(E,C,I,D,Q) && mAll2(F,B,H)) && mNot(F,src(3, 0))) K=M=F;
        if ((mNot(E,D) && mAll4(E,A,G,F,R) && mAll2(D,B,H)) && mNot(D,src(-3, 0))) J=L=D;
        if ((mNot(E,H) && mAll4(E,G,I,B,P) && mAll2(H,D,F)) && mNot(H,src(0, 3))) L=M=H;
        if ((mNot(E,B) && mAll4(E,A,C,H,S) && mAll2(B,D,F)) && mNot(B,src(0, -3))) J=K=B;

        // remove tips of bright triangles on dark backgrounds
        if ((Bl<El) && mAll4(E,G,H,I,S) && mNone4(E,A,D,C,F)) J=K=B;
        if ((Hl<El) && mAll4(E,A,B,C,P) && mNone4(E,D,G,I,F)) L=M=H;
        if ((Fl<El) && mAll4(E,A,D,G,Q) && mNone4(E,B,C,I,H)) K=M=F;
        if ((Dl<El) && mAll4(E,C,F,I,R) && mNone4(E,B,A,G,H)) J=L=D;

        // 2:1 and 1:2 slopes of constant colour
        if (mNot(H,B)) {
          if (mNot(H,A) && mNot(H,E) && mNot(H,C)) {
            if (mAll3(H,G,F,R) && mNone2(H,D,src(2, -1))) L=M;
            if (mAll3(H,I,D,Q) && mNone2(H,F,src(-2, -1))) M=L;
          }
          if (mNot(B,I) && mNot(B,G) && mNot(B,E)) {
            if (mAll3(B,A,F,R) && mNone2(B,D,src(2, 1))) J=K;
            if (mAll3(B,C,D,Q) && mNone2(B,F,src(-2, 1))) K=J;
          }
        }
        if (mNot(F,D)) {
          if (mNot(D,I) && mNot(D,E) && mNot(D,C)) {
            if (mAll3(D,A,H,S) && mNone2(D,B,src(1, 2))) J=L;
            if (mAll3(D,G,B,P) && mNone2(D,H,src(1, -2))) L=J;
          }
          if (mNot(F,E) && mNot(F,A) && mNot(F,G)) {
            if (mAll3(F,C,H,S) && mNone2(F,B,src(-1, 2))) K=M;
            if (mAll3(F,I,B,P) && mNone2(F,H,src(-1, -2))) M=K;
          }
        }
      }
#undef src

      // which of the 4 output pixels of this texel the sample falls in
      vec2 a = fract(uv);
      return (a.x < 0.5) ? (a.y < 0.5 ? J : L) : (a.y < 0.5 ? K : M);
    }
#endif

#endif

    void main() {
      // draw-area clipping is done with gl.scissor in flushBuffer()
      // alpha is VRAM bit 15: 0 for untextured pixels, the texel's bit 15
      // for textured ones (blending always keeps the source alpha)
      bool transparentPrimitive = 2u == (packetId & 2u);
#ifdef FILTER_XBR
      // texels per output pixel, for xBR; derivatives must be taken in
      // uniform control flow
      vec2 texelsPerPixel = fwidth(v_vramCoord);
#endif

      if (0x00u == (packetId & 0x04u)) {
        outColor = vec4(v_color, 0.0);
      }
      else {
        vec4 tc;
#ifdef TEXTURE_FILTERS
        int texFilter = (v_flags & 1u) != 0u ? u_spriteFilter : u_textureFilter;

        if (false) { }
#ifdef FILTER_MMPX
        else if (texFilter == 4) {
          tc = mmpxTexel();
          if (tc == vec4(0.0)) discard;
        }
#endif
#ifdef FILTER_BICUBIC
        else if (texFilter == 5) {
          float ialpha;
          tc = bicubicTexel(ialpha);
          if (ialpha < 0.5) discard;
        }
#endif
#ifdef FILTER_XBR
        else if (texFilter == 3) {
          float ialpha;
          float scale = v_textureMode >= 2u && u_fullResTextures ? float(u_scale) : 1.0;
          float delta1 = clamp(max(texelsPerPixel.x, texelsPerPixel.y) * scale, 1.0 / 16.0, 1.0);
          tc = xbrTexel(delta1, ialpha);
          if (ialpha < 0.5) discard;
        }
#endif
#ifdef FILTER_BILINEAR
        else if (texFilter == 1 || texFilter == 2) {
          float ialpha;
          tc = filteredTexel(texFilter, ialpha);
          if (ialpha < 0.5) discard;
        }
#endif
        else
#else
        const int texFilter = 0;
#endif
        if (v_textureMode >= 2u && u_fullResTextures) {
          // texel and 4x sub-texel from the interpolated coordinate; the
          // texture window applies to the texel
          ivec2 q = ivec2(floor(v_vramCoord * float(u_scale)));
          tc = vram16BitFull(textureWindow(q >> u_scaleShift), q & (u_scale - 1));
        }
        else {
          int tx = ((int(v_vramCoord.x) & 255) & ~twin.x) | (twin.z & twin.x);
          int ty = ((int(v_vramCoord.y) & 255) & ~twin.y) | (twin.a & twin.y);

          if (v_textureMode == 0u) tc = vram4bit(tx, ty);
          if (v_textureMode == 1u) tc = vram8bit(tx, ty);
          if (v_textureMode == 2u) tc = vram16Bit(tx, ty);
          if (v_textureMode == 3u) tc = vram16Bit(tx, ty);
        }

        if (texFilter == 0 && tc.rgba == vec4(0.0, 0.0, 0.0, 0.0)) discard;

        bool isTransparentPolygonOrRectangle = (packetId & 0x80u) == 0x80u;
        if (isTransparentPolygonOrRectangle) {
          if (transparentPrimitive) {
            if (tc.a <= 0.0) {
              discard;
            }
            else {
              outColor = vec4(tc.rgb * v_color, 1.0);
            }
          }
          else {
            if (tc.a > 0.0) {
              discard;
            }
            else {
              outColor = vec4(tc.rgb * v_color, 0.0);
            }
          }
        }
        else {
          if (transparentPrimitive) {
            if (tc.a <= 0.0) {
              discard;
            }
            else {
              outColor = vec4(tc.rgb * v_color, 1.0);
            }
          }
          else {
            outColor = vec4(tc.rgb * v_color, tc.a);
          }
        }
      }

      if (u_setMask) outColor.a = 1.0;

#ifdef CHECK_MASK
      // GP0(E6h) bit 1: pixels with bit 15 set must not be drawn over. They
      // are marked with depth 1.0, which no primitive id reaches, so the
      // GREATER depth test rejects later fragments there
      gl_FragDepth = outColor.a >= 0.5 ? 1.0 : gl_FragCoord.z;
#endif
    }
  `,
    vramUploadVertex: `#version 300 es
    // one triangle covering the viewport; the scissor selects the rectangle
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }
  `,
    vramUpload: `#version 300 es
    precision highp float;
    precision highp int;
    precision highp usampler2D;

    // raw 15-bit VRAM words at native resolution, same coordinates as VRAM
    uniform usampler2D u_source;
    // log2 of the VRAM render scale
    uniform int u_scaleShift;
    // vramShadow, in sync with vram for the uploaded area (check mask)
    uniform sampler2D u_dest;
    // GP0(E6h) mask bits
    uniform bool u_setMask;
    uniform bool u_checkMask;

    out vec4 outColor;

    void main() {
      if (u_checkMask && texelFetch(u_dest, ivec2(gl_FragCoord.xy), 0).a >= 0.5) discard;
      uint c = texelFetch(u_source, ivec2(gl_FragCoord.xy) >> u_scaleShift, 0).r;
      if (u_setMask) c |= 0x8000u;
      outColor = vec4(
        float((c & 31u) << 3) / 255.0,
        float(((c >> 5) & 31u) << 3) / 255.0,
        float(((c >> 10) & 31u) << 3) / 255.0,
        (c & 0x8000u) != 0u ? 1.0 : 0.0);
    }
  `,
    vramCopy: `#version 300 es
    precision highp float;
    precision highp int;

    // vramShadow, in sync with vram for the source and destination areas
    uniform sampler2D u_vram;
    // (source - destination) at 4x
    uniform ivec2 u_offset;
    // GP0(E6h) mask bits
    uniform bool u_setMask;
    uniform bool u_checkMask;

    out vec4 outColor;

    // VRAM -> VRAM copy that honours the mask bits
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      if (u_checkMask && texelFetch(u_vram, p, 0).a >= 0.5) discard;
      outColor = texelFetch(u_vram, p + u_offset, 0);
      if (u_setMask) outColor.a = 1.0;
    }
  `,
    vramMaskDepth: `#version 300 es
    precision highp float;

    // vramShadow, in sync with vram for the scissored area
    uniform sampler2D u_vram;

    out vec4 outColor;

    // depth 1.0 where VRAM bit 15 is set, untouched elsewhere
    void main() {
      if (texelFetch(u_vram, ivec2(gl_FragCoord.xy), 0).a < 0.5) discard;
      gl_FragDepth = 1.0;
      outColor = vec4(0.0);
    }
  `,
    superXbr: `#version 300 es
    /*
       Super-xBR, adapted from libretro's glsl-shaders xbr/shaders/super-xbr
       (pass0, pass1, pass2; MODE 0, default parameters)

       Copyright (c) 2015 Hyllian - sergiogdb@gmail.com

       Permission is hereby granted, free of charge, to any person obtaining a copy
       of this software and associated documentation files (the "Software"), to deal
       in the Software without restriction, including without limitation the rights
       to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
       copies of the Software, and to permit persons to whom the Software is
       furnished to do so, subject to the following conditions:

       The above copyright notice and this permission notice shall be included in
       all copies or substantial portions of the Software.

       THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
       IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
       FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
       AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
       LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
       OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
       THE SOFTWARE.
    */
    precision highp float;
    precision highp int;

    // One doubling is three passes over textures in display order (texel
    // (x, y) is display pixel (x, y)):
    //   1 diagonal:   one pixel per source pixel, the new value at its
    //                 lower-right corner, from the 4x4 source pixels around it
    //   2 orthogonal: 2x size; even/even pixels are the source, odd/odd the
    //                 diagonal pass, the rest are interpolated from that lattice
    //   3 realign:    2x size; the doubled image is a quarter source pixel off,
    //                 so each pixel is re-interpolated at its upper-left corner
    // Pass 0 copies the native 15-bit display area out of the scaled VRAM,
    // with alpha 1 where the pixel's u_scale x u_scale VRAM block is one
    // colour (native-resolution content: sprites, 2D, uploads) and 0 where it
    // holds finer detail (polygon edges, shading, textures at render scale).
    uniform sampler2D u_source;   // input of the pass (VRAM for pass 0)
    uniform sampler2D u_original; // pass 2: the image passes 1 and 2 double
    uniform int       u_pass;
    uniform ivec4     u_disp;     // pass 0: display area (x0, y0, x1, y1)
    uniform int       u_scale;    // VRAM render scale

    out vec4 outColor;

    vec3 src(ivec2 p) { return texelFetch(u_source, clamp(p, ivec2(0), textureSize(u_source, 0) - 1), 0).rgb; }
    vec3 org(ivec2 p) { return texelFetch(u_original, clamp(p, ivec2(0), textureSize(u_original, 0) - 1), 0).rgb; }
    // pass 2 lattice: (2x, 2y) is the original, (2x+1, 2y+1) the diagonal pass
    vec3 lat(ivec2 p) { return (p.x & 1) == 0 ? org(p >> 1) : src(p >> 1); }

    float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
    float df(float a, float b) { return abs(a - b); }

    float d_wd(vec3 wa, vec3 wb, float b0, float b1, float c0, float c1, float c2, float d0, float d1, float d2, float d3, float e1, float e2, float e3, float f2, float f3) {
      return wa.x * (df(c1, c2) + df(c1, c0) + df(e2, e1) + df(e2, e3)) + wa.y * (df(d2, d3) + df(d0, d1))
           + wa.z * (df(d1, d3) + df(d0, d2)) + wb.x * df(d1, d2) + wb.y * (df(c0, c2) + df(e1, e3)) + wb.z * (df(b0, b1) + df(f2, f3));
    }
    float hv_wd(vec3 wa, vec3 wb, float i1, float i2, float i3, float i4, float e1, float e2, float e3, float e4) {
      return wb.x * (df(i1, i2) + df(i3, i4)) + wa.x * (df(i1, e1) + df(i2, e2) + df(i3, e3) + df(i4, e4))
           + wa.z * (df(i1, e2) + df(i3, e4) + df(e1, i2) + df(e3, i4));
    }

    /*
                                  P1
         |P0|B |C |P1|         C     F4
         |D |E |F |F4|      B     F     I4
         |G |H |I |I4|   P0    E  A  I     P3
         |P2|H5|I5|P3|      D     H     I5
                               G     H5
                                  P2
       A, the new pixel, is interpolated from the 16 around it, in the
       stronger of the two diagonal and of the two orthogonal directions.
    */
    vec3 superXbr(vec3 P0, vec3 P1, vec3 P2, vec3 P3, vec3 B, vec3 C, vec3 D, vec3 E,
                  vec3 F, vec3 G, vec3 H, vec3 I, vec3 F4, vec3 I4, vec3 H5, vec3 I5,
                  vec3 wa, vec3 wb, float weight1, float weight2) {
      float b = luma(B), c = luma(C), d = luma(D), e = luma(E);
      float f = luma(F), g = luma(G), h = luma(H), i = luma(I);
      float i4 = luma(I4), p0 = luma(P0), i5 = luma(I5), p1 = luma(P1);
      float h5 = luma(H5), p2 = luma(P2), f4 = luma(F4), p3 = luma(P3);

      // edgeness in the diagonal and in the horizontal/vertical directions
      float d_edge = d_wd(wa, wb, d, b, g, e, c, p2, h, f, p1, h5, i, f4, i5, i4)
                   - d_wd(wa, wb, c, f4, b, f, i4, p0, e, i, p3, d, h, i5, g, h5);
      float hv_edge = hv_wd(wa, wb, f, i, e, h, c, i5, b, h5) - hv_wd(wa, wb, e, f, h, i, d, f4, g, i4);
      float edge_strength = smoothstep(0.0, 0.6 + 0.000001, abs(d_edge));

      // two-tap filters in four directions
      vec4 w1 = vec4(-weight1, weight1 + 0.5, weight1 + 0.5, -weight1);
      vec4 w2 = vec4(-weight2, weight2 + 0.25, weight2 + 0.25, -weight2);
      vec3 c1 = mat4x3(P2, H, F, P1) * w1;
      vec3 c2 = mat4x3(P0, E, I, P3) * w1;
      vec3 c3 = mat4x3(D + G, E + H, F + I, F4 + I4) * w2;
      vec3 c4 = mat4x3(C + B, F + E, I + H, I5 + H5) * w2;

      // blend the strongest diagonal and orthogonal directions
      vec3 color = mix(mix(c1, c2, step(0.0, d_edge)), mix(c3, c4, step(0.0, hv_edge)), 1.0 - edge_strength);

      // anti-ringing: stay within the four nearest pixels
      return clamp(color, min(min(E, F), min(H, I)), max(max(E, F), max(H, I)));
    }

    // diagonal passes (1 and 3): the 4x4 block whose top-left is base - 1
    vec3 diagonal(ivec2 base, vec3 wa, vec3 wb) {
#define S(dx, dy) src(base + ivec2(dx, dy))
      return superXbr(S(-1, -1), S(2, -1), S(-1, 2), S(2, 2), S(0, -1), S(1, -1), S(-1, 0), S(0, 0),
                      S(1, 0), S(-1, 1), S(0, 1), S(1, 1), S(2, 0), S(2, 1), S(0, 2), S(1, 2),
                      wa, wb, 1.29633 / 10.0, 1.75068 / 10.0 / 2.0);
#undef S
    }

    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);

      if (u_pass == 0) {
        p = clamp(p, ivec2(0), u_disp.zw - u_disp.xy);
        ivec2 v = ivec2((u_disp.x + p.x) & 1023, (u_disp.y + p.y) & 511) * u_scale;
        vec3 c = texelFetch(u_source, v + (u_scale >> 1), 0).rgb;
        bool same = true;
        for (int y = 0; y < u_scale; ++y)
          for (int x = 0; x < u_scale; ++x)
            same = same && texelFetch(u_source, v + ivec2(x, y), 0).rgb == c;
        outColor = vec4(c, same ? 1.0 : 0.0);
        return;
      }
      if (u_pass == 1) {
        outColor = vec4(diagonal(p, vec3(2.0, 1.0, -1.0), vec3(4.0, -1.0, 1.0)), 1.0);
        return;
      }
      if (u_pass == 3) {
        outColor = vec4(diagonal(p - 1, vec3(1.0, 0.0, 2.0), vec3(3.0, -2.0, 1.0)), 1.0);
        return;
      }

      // pass 2: lattice pixels are copied, the others interpolated along
      // the diamond of lattice pixels around them (g1, g2 its two axes)
      bool ex = (p.x & 1) == 0, ey = (p.y & 1) == 0;
      if (ex == ey) {
        outColor = vec4(lat(p), 1.0);
        return;
      }
      ivec2 g1 = ex ? ivec2(0, 1) : ivec2(1, 0);
      ivec2 g2 = g1.yx;
      vec3 color = superXbr(
        lat(p - 3 * g1),      lat(p - 3 * g2),      lat(p + 3 * g2),      lat(p + 3 * g1),
        lat(p - 2 * g1 - g2), lat(p - g1 - 2 * g2), lat(p - 2 * g1 + g2), lat(p - g1),
        lat(p - g2),          lat(p - g1 + 2 * g2), lat(p + g2),          lat(p + g1),
        lat(p + g1 - 2 * g2), lat(p + 2 * g1 - g2), lat(p + g1 + 2 * g2), lat(p + 2 * g1 + g2),
        vec3(8.0, 0.0, 0.0), vec3(0.0), 1.75068 / 10.0, 1.29633 / 10.0 / 2.0);
      outColor = vec4(color, 1.0);
    }
  `,
    vertex: `#version 300 es
    precision highp float;
  
    in vec2 a_position;
    in vec2 a_texcoord;
    in vec4 a_color;
   
    out vec2 v_texcoord;
    out vec2 v_vramCoord;
    out vec4 v_color;
    // VRAM render scale (4 or 8)
    uniform int u_scale;
    out vec2 v_pixelCoord;
  
    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
      gl_Position.x = (gl_Position.x - 512.0) / +512.0;
      gl_Position.y = (gl_Position.y - 256.0) / -256.0;
      v_vramCoord = a_texcoord; 
      v_pixelCoord = a_position;
      v_texcoord = a_texcoord * float(u_scale); // VRAM texture is 1024x512 times the render scale
      v_color = a_color;
    }
  `,
    displayScreen: `#version 300 es
    precision highp float;
    precision highp int;
     
    uniform sampler2D u_texture;
    uniform ivec4     u_disp;
    uniform ivec4     u_draw;
    uniform int       u_mode;
    uniform int       u_scale;
    uniform bool      u_tv_effect;
#if defined(SCREEN_XBR) || defined(SCREEN_SUPER_XBR)
    // above quality 1 (u_screenHybrid) the screen filter only applies to
    // pixels whose VRAM block is one colour; blocks with render-scale detail
    // (polygon edges, shading) keep the rendered pixels
    uniform bool      u_screenHybrid;
    // native display pixels, alpha 1 where the VRAM block is one colour
    uniform sampler2D u_screenMask;
#endif
#ifdef SCREEN_SUPER_XBR
    // Super-xBR result for the whole display area (programSuperXbr)
    uniform sampler2D u_screen;
#endif
  
    in vec2 v_texcoord;
    in vec2 v_vramCoord;
    in vec4 v_color;

    out vec4 outColor;
   
    int getSBGRfromRGBA(vec4 c) {
      int sbgr = 0;
      sbgr += int(c.r * 32.0);
      sbgr += int(c.g * 32.0) * 32;
      sbgr += int(c.b * 32.0) * 32 * 32;
      if (c.a >= 0.5) sbgr += 32768;
      return sbgr;
    }
  
    vec4 InterleavedGradientNoise() {
      vec2 uv = floor(v_vramCoord - vec2(u_disp.xy));

      const vec3 magic = vec3( 0.06711056, 0.00583715, 52.9829189 );
      float rnd = fract(magic.z * fract( dot( uv, magic.xy ) ) ) * (1.0 / 64.0);
      return vec4(rnd, rnd, rnd, 1.0);
    }
  
    vec4 tv_effect(vec3 col) {//return vec4(col, 1.0);
      vec2 resolution = vec2(u_disp.zw - u_disp.xy + ivec2(1,1));
      vec2 uv = (v_vramCoord - vec2(u_disp.xy)) / resolution;

      col *= step(0.0, uv.x) * step(0.0, uv.y);
      col *= 1.0 - step(1.0, uv.x) * 1.0 - step(1.0, uv.y);
    
      col *= 0.5 + 0.5 * 16.0 * uv.x * uv.y * (1.0 - uv.x) * (1.0 - uv.y);
      col *= vec3(0.98, 1.02, 0.98);
    
      if (resolution.y <= 288.0) {
        col -= ((int(uv.y * resolution.y * 2.0) & 1) == 0) ? 0.0 : 0.05; //scanline
        col -= ((int(uv.x * resolution.x * 2.0) & 1) == 0) ? 0.0 : 0.05; //pixel
      }
      else {
        col -= ((int(uv.y * resolution.y) & 1) == 0) ? 0.0 : 0.05; //scanline
        col -= ((int(uv.x * resolution.x * 2.0) & 1) == 0) ? 0.0 : 0.05; //pixel
      }

      return vec4(col, 1.0);
    }
    
    vec4 vram24Bit() {
      ivec2 ds = ivec2(v_vramCoord) - u_disp.xy;
  
      float tx = float(u_disp.x) + floor(float(ds.x) * 1.5);
      float ty = floor(v_texcoord.y);
  
      vec4 c1 = texelFetch(u_texture, ivec2(float(u_scale) * tx, ty), 0);
      int  sbgr1 = getSBGRfromRGBA(c1);
      vec4 c2 = texelFetch(u_texture, ivec2(float(u_scale) * (tx + 1.0), ty), 0);
      int  sbgr2 = getSBGRfromRGBA(c2);
  
      if ((ds.x & 1) == 1) {
        float r = float((sbgr1 >> 8) & 255) / 256.0;
        float g = float((sbgr2 >> 0) & 255) / 256.0;
        float b = float((sbgr2 >> 8) & 255) / 256.0;
    
        return vec4(r, g, b, 1.0);
      }
      else {
        float r = float((sbgr1 >> 0) & 255) / 256.0;
        float g = float((sbgr1 >> 8) & 255) / 256.0;
        float b = float((sbgr2 >> 0) & 255) / 256.0;
    
        return vec4(r, g, b, 1.0);
      }
    }

    // FMV and screen filters are compiled into display program variants
    // (FMV_SMOOTH, FMV_XBR, SCREEN_XBR, SCREEN_SUPER_XBR, with DISPLAY_FILTERS
    // for any of them) only when selected, keeping the default display shader
    // small
#ifdef DISPLAY_FILTERS
    // ---- 24-bit display filters (FMV) ----

    // decoded 24-bit pixel p (relative to the display start), clamped to the
    // display area; same decode and scale as vram24Bit()
    vec3 fmv24(ivec2 p) {
      p = clamp(p, ivec2(0), u_disp.zw - u_disp.xy);
      int tx = u_disp.x + ((p.x * 3) >> 1);
      int ty = ((u_disp.y + p.y) & 511) * u_scale;
      int sbgr1 = getSBGRfromRGBA(texelFetch(u_texture, ivec2((tx & 1023) * u_scale, ty), 0));
      int sbgr2 = getSBGRfromRGBA(texelFetch(u_texture, ivec2(((tx + 1) & 1023) * u_scale, ty), 0));
      ivec3 c = (p.x & 1) == 1
        ? ivec3((sbgr1 >> 8) & 255, sbgr2 & 255, (sbgr2 >> 8) & 255)
        : ivec3(sbgr1 & 255, (sbgr1 >> 8) & 255, sbgr2 & 255);
      return vec3(c) / 256.0;
    }

    // position in 24-bit pixels, pixel centres at +0.5
    vec2 fmvPos() {
      return v_vramCoord - vec2(u_disp.xy);
    }

    // ---- 15-bit screen filters ----

    // native 15-bit display pixel p (relative to the display start), clamped
    // to the display area; the centre texel of its block in the scaled VRAM,
    // the same texel vram16Bit() shows at quality 1
    vec3 screen16(ivec2 p) {
      p = clamp(p, ivec2(0), u_disp.zw - u_disp.xy);
      ivec2 v = ivec2((u_disp.x + p.x) & 1023, (u_disp.y + p.y) & 511);
      return texelFetch(u_texture, v * u_scale + (u_scale >> 1), 0).rgb;
    }
#endif

#ifdef FMV_SMOOTH
    // Smooth: bicubic over 4x4 decoded pixels, with Catmull-Rom (sharp) for
    // luma and a cubic B-spline (soft) for chroma. MDEC stores chroma at half
    // resolution in 8x8 blocks, so the softer chroma kernel hides the colour
    // blocking while edges keep their detail.
    vec4 catmullRom(float t) {
      float t2 = t * t, t3 = t2 * t;
      return vec4(-0.5 * t3 + t2 - 0.5 * t,
                   1.5 * t3 - 2.5 * t2 + 1.0,
                  -1.5 * t3 + 2.0 * t2 + 0.5 * t,
                   0.5 * t3 - 0.5 * t2);
    }
    vec4 bSpline(float t) {
      float t2 = t * t, t3 = t2 * t, u = 1.0 - t;
      return vec4(u * u * u, 3.0 * t3 - 6.0 * t2 + 4.0, -3.0 * t3 + 3.0 * t2 + 3.0 * t + 1.0, t3) / 6.0;
    }
    vec4 fmvSmooth() {
      vec2 t = fmvPos() - 0.5;
      ivec2 i = ivec2(floor(t));
      vec2 f = t - floor(t);
      vec4 lx = catmullRom(f.x), ly = catmullRom(f.y);
      vec4 cx = bSpline(f.x), cy = bSpline(f.y);
      const vec3 Y = vec3(0.299, 0.587, 0.114);
      float luma = 0.0;
      vec3 chroma = vec3(0.0);
      for (int y = 0; y < 4; ++y) {
        for (int x = 0; x < 4; ++x) {
          vec3 c = fmv24(i + ivec2(x - 1, y - 1));
          float l = dot(c, Y);
          luma += lx[x] * ly[y] * l;
          chroma += cx[x] * cy[y] * (c - l);
        }
      }
      return vec4(clamp(vec3(luma) + chroma, 0.0, 1.0), 1.0);
    }
#endif

#ifdef SCREEN_SUPER_XBR
    // Super-xBR: the multi-pass result covers the display area exactly
    vec4 screenSuperXbr() {
      vec2 size = vec2(u_disp.zw - u_disp.xy + ivec2(1));
      return vec4(texture(u_screen, fmvPos() / size).rgb, 1.0);
    }
#endif

#if defined(SCREEN_XBR) || defined(SCREEN_SUPER_XBR)
    vec4 vram16Bit();
#ifdef SCREEN_XBR
    vec4 displayXbr(bool fmv);
#endif

    // above quality 1: the filtered pixel where the block and its eight
    // neighbours are one colour each, the rendered pixel elsewhere. The
    // filters read the neighbouring native pixels, and next to a block with
    // detail its native pixel (the block centre) does not represent it, so
    // e.g. magnified textures would get stray colours at texel edges.
    vec4 screenHybrid(vec4 filtered) {
      ivec2 p = ivec2(floor(fmvPos()));
      ivec2 last = u_disp.zw - u_disp.xy;
      for (int y = -1; y <= 1; ++y)
        for (int x = -1; x <= 1; ++x)
          if (texelFetch(u_screenMask, clamp(p + ivec2(x, y), ivec2(0), last), 0).a < 0.5) return vram16Bit();
      return filtered;
    }

    vec4 screenFiltered() {
#ifdef SCREEN_XBR
      vec4 filtered = displayXbr(false);
#else
      vec4 filtered = screenSuperXbr();
#endif
      return u_screenHybrid ? screenHybrid(filtered) : filtered;
    }
#endif

#if defined(FMV_XBR) || defined(SCREEN_XBR)
    vec4 xbrDf(vec4 a, vec4 b) { return abs(a - b); }
    vec4 xbrDiff(vec4 a, vec4 b) { return vec4(notEqual(a, b)); }
    vec4 xbrEq(vec4 a, vec4 b) { return step(xbrDf(a, b), vec4(15.0)); }
    vec4 xbrNeq(vec4 a, vec4 b) { return vec4(1.0) - xbrEq(a, b); }
    vec4 xbrWd(vec4 a, vec4 b, vec4 c, vec4 d, vec4 e, vec4 f, vec4 g, vec4 h) {
      return xbrDf(a, b) + xbrDf(a, c) + xbrDf(d, e) + xbrDf(d, f) + 4.0 * xbrDf(g, h);
    }
    // xBR-lv2 (Hyllian, MIT; licence with the texture filters above) on the
    // display pixels: decoded 24-bit (FMV filter) or native 15-bit (screen
    // filter). The blend width follows the display scale.
    float fmvLuma(vec3 c) { return dot(c, vec3(14.352, 28.176, 5.472)); }
    vec3 displayPixel(ivec2 p, bool fmv) { return fmv ? fmv24(p) : screen16(p); }
    vec4 displayXbr(bool fmv) {
      vec2 pos = fmvPos();
      ivec2 q = ivec2(floor(pos));
      vec2 fp = fract(pos);
      float delta1 = clamp(abs(dFdx(pos.x)), 1.0 / 16.0, 1.0);

#define XT(dx, dy) displayPixel(q + ivec2(dx, dy), fmv)
      vec3 A1 = XT(-1, -2), B1 = XT(0, -2), C1 = XT(1, -2);
      vec3 A  = XT(-1, -1), B  = XT(0, -1), C  = XT(1, -1);
      vec3 D  = XT(-1,  0), E  = XT(0,  0), F  = XT(1,  0);
      vec3 G  = XT(-1,  1), H  = XT(0,  1), I  = XT(1,  1);
      vec3 G5 = XT(-1,  2), H5 = XT(0,  2), I5 = XT(1,  2);
      vec3 A0 = XT(-2, -1), D0 = XT(-2, 0), G0 = XT(-2, 1);
      vec3 C4 = XT( 2, -1), F4 = XT( 2, 0), I4 = XT( 2, 1);
#undef XT

      vec4 b  = vec4(fmvLuma(B), fmvLuma(D), fmvLuma(H), fmvLuma(F));
      vec4 c  = vec4(fmvLuma(C), fmvLuma(A), fmvLuma(G), fmvLuma(I));
      vec4 d  = b.yzwx;
      vec4 e  = vec4(fmvLuma(E));
      vec4 f  = b.wxyz;
      vec4 g  = c.zwxy;
      vec4 h  = b.zwxy;
      vec4 i  = c.wxyz;
      vec4 i4 = vec4(fmvLuma(I4), fmvLuma(C1), fmvLuma(A0), fmvLuma(G5));
      vec4 i5 = vec4(fmvLuma(I5), fmvLuma(C4), fmvLuma(A1), fmvLuma(G0));
      vec4 h5 = vec4(fmvLuma(H5), fmvLuma(F4), fmvLuma(B1), fmvLuma(D0));
      vec4 f4 = h5.yzwx;

      const vec4 Ao = vec4( 1.0, -1.0, -1.0,  1.0);
      const vec4 Bo = vec4( 1.0,  1.0, -1.0, -1.0);
      const vec4 Co = vec4( 1.5,  0.5, -0.5,  0.5);
      const vec4 Ax = vec4( 1.0, -1.0, -1.0,  1.0);
      const vec4 Bx = vec4( 0.5,  2.0, -0.5, -2.0);
      const vec4 Cx = vec4( 1.0,  1.0, -0.5,  0.0);
      const vec4 Ay = vec4( 1.0, -1.0, -1.0,  1.0);
      const vec4 By = vec4( 2.0,  0.5, -2.0, -0.5);
      const vec4 Cy = vec4( 2.0,  0.0, -1.0,  0.5);
      const vec4 Ci = vec4(0.25);

      vec4 delta   = vec4(delta1);
      vec4 delta_l = vec4(0.5 * delta1, delta1, 0.5 * delta1, delta1);
      vec4 delta_u = delta_l.yxwz;

      vec4 fx   = Ao * fp.y + Bo * fp.x;
      vec4 fx_l = Ax * fp.y + Bx * fp.x;
      vec4 fx_u = Ay * fp.y + By * fp.x;

      vec4 irlv0 = xbrDiff(e, f) * xbrDiff(e, h);
      vec4 irlv1 = irlv0 * (xbrNeq(f, b) * xbrNeq(f, c) + xbrNeq(h, d) * xbrNeq(h, g)
        + xbrEq(e, i) * (xbrNeq(f, f4) * xbrNeq(f, i4) + xbrNeq(h, h5) * xbrNeq(h, i5))
        + xbrEq(e, g) + xbrEq(e, c));
      vec4 irlv2l = xbrDiff(e, g) * xbrDiff(d, g);
      vec4 irlv2u = xbrDiff(e, c) * xbrDiff(b, c);

      vec4 fx45i = clamp((fx   + delta   - Co - Ci) / (2.0 * delta  ), 0.0, 1.0);
      vec4 fx45  = clamp((fx   + delta   - Co     ) / (2.0 * delta  ), 0.0, 1.0);
      vec4 fx30  = clamp((fx_l + delta_l - Cx     ) / (2.0 * delta_l), 0.0, 1.0);
      vec4 fx60  = clamp((fx_u + delta_u - Cy     ) / (2.0 * delta_u), 0.0, 1.0);

      vec4 wd1 = xbrWd(e, c,  g, i, h5, f4, h, f);
      vec4 wd2 = xbrWd(h, d, i5, f, i4,  b, e, i);

      vec4 edri  = step(wd1, wd2) * irlv0;
      vec4 edr   = step(wd1 + vec4(0.1), wd2) * step(vec4(0.5), irlv1);
      vec4 edr_l = step(2.0 * xbrDf(f, g), xbrDf(h, c)) * irlv2l * edr;
      vec4 edr_u = step(2.0 * xbrDf(h, c), xbrDf(f, g)) * irlv2u * edr;

      fx45  = edr   * fx45;
      fx30  = edr_l * fx30;
      fx60  = edr_u * fx60;
      fx45i = edri  * fx45i;

      vec4 px = step(xbrDf(e, f), xbrDf(e, h));
      vec4 maximos = max(max(fx30, fx60), max(fx45, fx45i));

      vec3 res1 = E;
      res1 = mix(res1, mix(H, F, px.x), maximos.x);
      res1 = mix(res1, mix(B, D, px.z), maximos.z);
      vec3 res2 = E;
      res2 = mix(res2, mix(F, B, px.y), maximos.y);
      res2 = mix(res2, mix(D, H, px.w), maximos.w);

      vec3 d1 = abs(E - res1), d2 = abs(E - res2);
      return vec4(mix(res1, res2, step(d1.r + d1.g + d1.b, d2.r + d2.g + d2.b)), 1.0);
    }
#endif

    vec4 vram16Bit() {
      return texelFetch(u_texture, ivec2(v_texcoord), 0);
    }

    vec4 vram8bit() {
      vec4 color = texelFetch(u_texture, ivec2(v_texcoord), 0);
      int sbgr = getSBGRfromRGBA(color);

      int bit = int(v_texcoord.x) & 1;
      int clutIndex = (sbgr >> (bit * 8)) & 0xff;

      float v = float(clutIndex) / 255.0;
      return vec4(v, v, v, 1.0); 
    }

    vec4 vram4bit() {
      vec4 color = texelFetch(u_texture, ivec2(v_texcoord), 0);
      int sbgr = getSBGRfromRGBA(color);

      int bit = int(v_texcoord.x) & 3;
      int clutIndex = (sbgr >> (bit * 4)) & 0xf;

      float v = float(clutIndex) / 15.0;
      return vec4(v, v, v, 1.0); 
    }

    vec4 gpuState() {
      ivec2 texel = ivec2(v_vramCoord).xy;

      vec4 color = texelFetch(u_texture, ivec2(v_texcoord), 0);
      float r = 0.0, g = 0.0, b = 0.0;
      if (texel.x >= u_draw.x && texel.y >= u_draw.y && texel.x <= u_draw.z && texel.y <= u_draw.w) {
        if (texel.x == u_draw.x || texel.x == u_draw.z) color.rgb = vec3(1.0, 0.0, 0.0);
        if (texel.y == u_draw.y || texel.y == u_draw.w) color.rgb = vec3(1.0, 0.0, 0.0);
      }
      if (texel.x >= u_disp.x && texel.y >= u_disp.y && texel.x <= u_disp.z && texel.y <= u_disp.w) {
        if (texel.x == u_disp.x || texel.x == u_disp.z) color.rgb = vec3(0.0, 0.0, 1.0);
        if (texel.y == u_disp.y || texel.y == u_disp.w) color.rgb = vec3(0.0, 0.0, 1.0);
      }
      return color;
    }

    void main() {
      vec4 color = vec4(0.0, 0.0, 0.0, 0.0);

      switch (u_mode) {
        case 7: outColor = gpuState(); return;

#if defined(FMV_SMOOTH)
        case 1: color = fmvSmooth(); break;
#elif defined(FMV_XBR)
        case 1: color = displayXbr(true); break;
#else
        case 1: color = vram24Bit(); break;
#endif
#if defined(SCREEN_XBR) || defined(SCREEN_SUPER_XBR)
        case 0: color = screenFiltered(); break;
#else
        case 0: color = vram16Bit(); break;
#endif
        case 6: color = vram16Bit(); break;
        case 2: color = vram8bit(); break;
        case 3: color = vram4bit(); break;
      }

      if (u_mode <= 1) {
        vec4 displayColor = color + InterleavedGradientNoise();
        outColor = u_tv_effect ? tv_effect(displayColor.rgb) : displayColor;
      }
      else {
        outColor = color;
      }
    }
  `,
  };

};
/* Copyright (c) 2026 Vacho Aivazov. SPDX-License-Identifier: AGPL-3.0-only */
// Word count by four-opcode group, starting at GP0(20h). Zero marks polylines.
const drawLengths = [
  4, 7, 5, 9, 6, 9, 8, 12, 3, 3, 0, 0,
  4, 4, 0, 0, 3, 4, 2, 1, 2, 3, 2, 3,
];

export function packetEnd(words, start, limit) {
  const opcode = words[start] >>> 24;
  if (opcode < 0x20 || opcode >= 0xe0) return start + (opcode === 2 ? 3 : 1);
  if (opcode >= 0x80) return limit + 1;
  const length = drawLengths[(opcode - 0x20) >> 2];
  if (length) return start + length;
  const stride = (opcode & 16) ? 2 : 1;
  let cursor = start + (stride === 2 ? 4 : 3);
  while (cursor < limit && ((words[cursor] & 0xf000f000) >>> 0) !== 0x50005000) cursor += stride;
  return cursor + 1;
}

export function createRenderer(canvas, { sharpTextures = false, scale: renderScale = 4 } = {}) {
  const settings = {
    quality: renderScale, overscan: 0, ambilight: false, fullResTextures: false,
    textureFilter: sharpTextures ? 2 : 0,
  };
  let primitiveId = 0, renderer, area;
  const gpu = {
    status: 0, twin: 0, txflip: 0, tyflip: 0, quadU: 0, quadV: 0,
    getDisplayArea: () => ({ ...area }),
    updateTexturePage(page) { this.status = (this.status & ~0x1ff) | (page & 0x1ff); },
  };
const shaders = makeShaders();
  /**
   * Creates and compiles a shader.
   *
   * @param {!WebGLRenderingContext} gl The WebGL Context.
   * @param {string} shaderSource The GLSL source code for the shader.
   * @param {number} shaderType The type of shader, VERTEX_SHADER or
   *     FRAGMENT_SHADER.
   * @return {!WebGLShader} The shader.
   */
  function compileShader(gl, shaderSource, shaderType) {
    // Create the shader object
    var shader = gl.createShader(shaderType);

    // Set the shader source code.
    gl.shaderSource(shader, shaderSource);

    // Compile the shader
    gl.compileShader(shader);

    // Check if it compiled
    var success = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
    if (!success) {
      // Something went wrong during compilation; get the error
      throw "could not compile shader:" + gl.getShaderInfoLog(shader);
    }

    return shader;
  }

  /**
   * Creates a program from 2 shaders.
   *
   * @param {!WebGLRenderingContext) gl The WebGL context.
   * @param {!WebGLShader} vertexShader A vertex shader.
   * @param {!WebGLShader} fragmentShader A fragment shader.
   * @return {!WebGLProgram} A program.
   */
  function createProgram(gl, vertexShader, fragmentShader) {
    // create a program.
    var program = gl.createProgram();

    // attach the shaders.
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);

    // link the program.
    gl.linkProgram(program);

    // Check if it linked.
    var success = gl.getProgramParameter(program, gl.LINK_STATUS);
    if (!success) {
      // something went wrong with the link
      throw ("program filed to link:" + gl.getProgramInfoLog(program));
    }

    return program;
  };

  /**
   * Creates a shader from enge:webgl2:shaders.
   *
   * @param {!WebGLRenderingContext} gl The WebGL Context.
   * @param {string} scriptId The name of the shader.
   * @param {string} opt_shaderType. The type of shader to create.
   * @return {!WebGLShader} A shader.
   */
  function createShaderFromScript(gl, scriptId, opt_shaderType, defines = []) {
    var shaderSource = shaders[scriptId];
    if (!shaderSource) {
      throw ("*** Error: unknown shader: " + scriptId);
    }

    // #define lines go right after the #version line, which must come first
    if (defines.length) {
      const eol = shaderSource.indexOf('\n');
      shaderSource = shaderSource.slice(0, eol + 1) + defines.map(d => `#define ${d}\n`).join('') + shaderSource.slice(eol + 1);
    }

    return compileShader(gl, shaderSource, opt_shaderType);
  };

  /**
   * Creates a program from 2 shaders in enge:webgl2:shaders.
   *
   * @param {!WebGLRenderingContext} gl The WebGL Context.
   * @param {string} vertexShaderId The name of the vertex shader.
   * @param {string} fragmentShaderId The name of the fragment shader.
   * @return {!WebGLProgram} A program
   */
  function createProgramFromScripts(gl, vertexShaderId, fragmentShaderId, defines = []) {
    var vertexShader = createShaderFromScript(gl, vertexShaderId, gl.VERTEX_SHADER);
    var fragmentShader = createShaderFromScript(gl, fragmentShaderId, gl.FRAGMENT_SHADER, defines);
    return createProgram(gl, vertexShader, fragmentShader);
  }

  /**
   *
   * @returns vertex-buffer
   */
  // layout: see vertexStride in enge:webgl2
  function createVertexBuffer(reverse = false) {
    // typed-array stores are about twice as fast as DataView calls; WebGL and
    // typed arrays both use the platform byte order
    // 36 bytes with the filter data (sprite flag, UV limits), 28 without
    let bytesPerVertex = 36;
    const buffer = new Uint8Array(36 * 43690);
    const i16 = new Int16Array(buffer.buffer);
    const u16 = new Uint16Array(buffer.buffer);
    const u32 = new Uint32Array(buffer.buffer);
    const f32 = new Float32Array(buffer.buffer);

    let index = 0;
    // flags and UV limits of the primitive being added (see setPrimitive)
    let flags = 0, umin = 0, vmin = 0, umax = 0, vmax = 0;
    buffer.setPrimitive = (f, u0, v0, u1, v1) => {
      flags = f; umin = u0; vmin = v0; umax = u1; vmax = v1;
    }
    buffer.addVertex = (x, y, u, v, c = 0x00808080, cl) => {
      if (reverse) {
        index -= bytesPerVertex;
      }
      const h = index >> 1, w = index >> 2;
      f32[w + 0] = x;
      f32[w + 1] = y;
      f32[w + 2] = primitiveId;
      i16[h + 6] = u;
      i16[h + 7] = v;
      u32[w + 4] = c;
      u32[w + 5] = gpu.twin;
      u16[h + 12] = cl;
      buffer[index + 26] = ((gpu.status >> 7) & 3) | ((gpu.status & 31) << 2);
      // flags and UV limits are only read by the filter shaders
      if (bytesPerVertex === 36) {
        buffer[index + 27] = flags;
        i16[h + 14] = umin;
        i16[h + 15] = vmin;
        i16[h + 16] = umax;
        i16[h + 17] = vmax;
      }
      if (!reverse) {
        index += bytesPerVertex;
      }
    }

    // vertex size: 36 with the filter data, 28 without; only while empty
    buffer.setStride = n => {
      bytesPerVertex = n;
      buffer.reset();
    }

    buffer.reset = () => {
      index = reverse ? buffer.length : 0;
    }

    buffer.canHold = vertices => {
      const free = reverse ? index : buffer.length - index;
      return free >= vertices * bytesPerVertex;
    }

    buffer.size = () => {
      if (reverse) {
        return (buffer.length - index) / bytesPerVertex;
      }
      return index / bytesPerVertex;
    }

    buffer.view = () => {
      if (reverse) {
        return new Uint8Array(buffer.buffer, index, buffer.length - index);
      }
      return new Uint8Array(buffer.buffer, 0, index);
    }

    buffer.base = () => {
      return reverse ? index : 0;
    }

    buffer.bytes = () => {
      return reverse ? buffer.length - index : index;
    }

    buffer.reset();
    return buffer;
  }


  // VRAM render scale: VRAM is rendered at scale x native resolution
  // (1024 x 512), scale is a power of two
  let scale = 4, scaleShift = 2;
  let vramWidth = 1024 * scale, vramHeight = 512 * scale;

  const $gpu = {
    // draw area that applies to the vertices currently queued; the da* fields
    // can already hold a newer area that only takes effect in updateDrawArea()
    clipL: 0, clipT: 0, clipR: 0, clipB: 0,
  };

  // staging for native-resolution (1024x512) VRAM uploads and readbacks
  const transfer = new Uint32Array(1024 * 512);
  const view = new Uint8Array(transfer.buffer);
  const vertexBuffer = createVertexBuffer();

  const ambilight = document.createElement('canvas').getContext('2d');
  ambilight.imageSmoothingEnabled = false;


  let gl = null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      failIfMajorPerformanceCaveat: true,
      // nothing reads the canvas after the frame is handed to the compositor:
      // the ambilight copy is taken in the same task, right after drawing
      preserveDrawingBuffer: false,
      premultipliedAlpha: false,
      depth: false,
      stencil: false,
    });
  }
  catch (e) {
    throw e;
  }

  if (!gl) throw new Error("WebGL2 unavailable");
  const [ONE, ZERO, CONSTANT_ALPHA, BLEND, FUNC_ADD, STENCIL_TEST, FRAMEBUFFER, READ_FRAMEBUFFER, DRAW_FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, RGBA, UNSIGNED_BYTE, NEAREST, COLOR_BUFFER_BIT]
    = [gl.ONE, gl.ZERO, gl.CONSTANT_ALPHA, gl.BLEND, gl.FUNC_ADD, gl.STENCIL_TEST, gl.FRAMEBUFFER, gl.READ_FRAMEBUFFER, gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST, gl.COLOR_BUFFER_BIT];
  const [gl_blendColor, gl_blendFuncSeparate, gl_blendEquationSeparate, gl_enable, gl_disable, gl_getUniformLocation, gl_texSubImage2D, gl_bindFramebuffer, gl_framebufferTexture2D, gl_blitFramebuffer, gl_enableVertexAttribArray, gl_getAttribLocation, gl_vertexAttribPointer, gl_bindTexture, gl_texImage2D, gl_createFramebuffer]
    = [gl.blendColor, gl.blendFuncSeparate, gl.blendEquationSeparate, gl.enable, gl.disable, gl.getUniformLocation, gl.texSubImage2D, gl.bindFramebuffer, gl.framebufferTexture2D, gl.blitFramebuffer, gl.enableVertexAttribArray, gl.getAttribLocation, gl.vertexAttribPointer, gl.bindTexture, gl.texImage2D, gl.createFramebuffer].map(a => a.bind(gl));

  const largePrimitive = (x1, y1, x2, y2, x3, y3, x4 = x3, y4 = y3) => {
    if (Math.abs(x1 - x2) > 1023) return true;
    if (Math.abs(x2 - x3) > 1023) return true;
    if (Math.abs(x3 - x1) > 1023) return true;
    if (Math.abs(x4 - x2) > 1023) return true;
    if (Math.abs(x4 - x3) > 1023) return true;
    if (Math.abs(y1 - y2) > 511) return true;
    if (Math.abs(y2 - y3) > 511) return true;
    if (Math.abs(y3 - y1) > 511) return true;
    if (Math.abs(y4 - y2) > 511) return true;
    if (Math.abs(y4 - y3) > 511) return true;
    return false;
  }

  // conservative: only rejects primitives whose vertices are all beyond one
  // edge of the draw area; partially visible ones are clipped by the scissor
  const outsideDrawArea = (x1, y1, x2, y2, x3, y3, x4 = x3, y4 = y3) => {
    if ((x1 < $gpu.daL) && (x2 < $gpu.daL) && (x3 < $gpu.daL) && (x4 < $gpu.daL)) return true;
    if ((x1 > $gpu.daR) && (x2 > $gpu.daR) && (x3 > $gpu.daR) && (x4 > $gpu.daR)) return true;
    if ((y1 < $gpu.daT) && (y2 < $gpu.daT) && (y3 < $gpu.daT) && (y4 < $gpu.daT)) return true;
    if ((y1 > $gpu.daB) && (y2 > $gpu.daB) && (y3 > $gpu.daB) && (y4 > $gpu.daB)) return true;
    return false;
  }

  // PGXP triangle vertices: integer position plus the 1/16-pixel fraction
  const addPreciseVertices = (buffer, frac, x1, y1, xy1, u1, v1, c1, x2, y2, xy2, u2, v2, c2, x3, y3, xy3, u3, v3, c3, cl) => {
    buffer.addVertex(x1 + (frac[xy1] & 15) / 16, y1 + ((frac[xy1] >> 4) & 15) / 16, u1, v1, c1, cl);
    buffer.addVertex(x2 + (frac[xy2] & 15) / 16, y2 + ((frac[xy2] >> 4) & 15) / 16, u2, v2, c2, cl);
    buffer.addVertex(x3 + (frac[xy3] & 15) / 16, y3 + ((frac[xy3] >> 4) & 15) / 16, u3, v3, c3, cl);
  }

  // ---- texture filtering support ----
  //
  // Filtered sampling reads neighbouring texels, so it is clamped to the
  // texels the primitive itself covers (its UV limits), as DuckStation does,
  // to keep neighbouring images in a texture atlas from bleeding in.
  const VERTEX_SPRITE = 1; // vertex flag: rectangle (GP0 60h-7Fh)
  const uvLimits = new Int16Array(4);
  // texture filters in use: picks the shader variant and whether polygons
  // need UV limits; latched at vblank so a frame's batches agree
  // filter settings as latched at the last vblank (see latchFilters)
  let textureFilter = settings.textureFilter | 0, spriteFilter = settings.spriteFilter | 0;
  let filtersActive = !!(textureFilter | spriteFilter);

  // texel range of a textured polygon packet, over all 3 or 4 vertices; the
  // upper bound is made inclusive (max - 1 unless the range is one texel)
  const polygonUVLimits = data => {
    const id = data[0] >>> 24;
    const per = (id & 0x10) ? 3 : 2, count = (id & 0x08) ? 4 : 3;
    let umin = 0x7fff, vmin = 0x7fff, umax = -0x8000, vmax = -0x8000;
    for (let k = 0; k < count; ++k) {
      const word = data[2 + k * per];
      const u = (word & 255) + gpu.quadU, v = ((word >>> 8) & 255) + gpu.quadV;
      if (u < umin) umin = u;
      if (u > umax) umax = u;
      if (v < vmin) vmin = v;
      if (v > vmax) vmax = v;
    }
    uvLimits[0] = umin;
    uvLimits[1] = vmin;
    uvLimits[2] = umax !== umin ? umax - 1 : umax;
    uvLimits[3] = vmax !== vmin ? vmax - 1 : vmax;
  }

  // Textures read the immutable native snapshot. Only a draw mask needs
  // a copy of the current color target, so skip per-primitive dirty tracking.
  const syncTextureSource = () => {};
  const touchArea = () => {};
  const commitPacketArea = () => {};
  const syncRegion = (x, y, w, h) => {
    const x0 = scale * x, y0 = scale * y;
    const x1 = scale * (x + w), y1 = scale * (y + h);
    gl_blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, COLOR_BUFFER_BIT, NEAREST);
  };



  // todo: refactor to completely move this class
  class WebGLRenderer {
    buffers = [
      createVertexBuffer(),     // 0-3: semi-transparent, per blend mode
      createVertexBuffer(),
      createVertexBuffer(),
      createVertexBuffer(),
      createVertexBuffer(true), // 4: opaque, filled backwards (front to back)
      createVertexBuffer(),     // 5: opaque in submission order (check mask)
    ];

    constructor() {
      this.mode = 'disp';
      this.fpsRenderCounter = 0;
      this.fpsCounter = 0;
      this.skipped = 0;
      this.seenRender = false;

      if (gl) {
        gl_disable(STENCIL_TEST);
        gl_disable(gl.DEPTH_TEST);
        gl_disable(BLEND);
        gl_disable(gl.CULL_FACE);
        gl_disable(gl.DITHER);
        gl_disable(gl.POLYGON_OFFSET_FILL);
        gl_disable(gl.SAMPLE_COVERAGE);
        gl_disable(gl.SCISSOR_TEST);

        gl_blendColor(0.0, 0.0, 0.0, 0.0);
        gl.clearDepth(0.0);

        this.displayBuffer = gl.createBuffer();
        // display shader variants by FMV filter (0 off, 1 smooth, 2 xBR) and
        // screen filter (0 off, 1 xBR, 2 Super-xBR)
        this.displayPrograms = new Map();
        this.programDisplay = getDisplayProgram(this, settings.fmvFilter | 0, screenFilterActive(0) ? settings.screenFilter | 0 : 0);
        this.renderBuffer = gl.createBuffer();
        // pixel shader variants by check mask and the filters in use (see
        // getRendererProgram); the unfiltered ones are made up front
        this.rendererPrograms = new Map();
        for (const buffer of this.buffers) buffer.setStride(filtersActive ? 36 : 28);
        this.programRenderer = getRendererProgram(this, false, 0, 0);
        this.programRendererCheckMask = getRendererProgram(this, true, 0, 0);
        this.programMaskDepth = createProgramMaskDepth();
        this.programCopy = createProgramCopy();
        this.programUpload = createProgramUpload();
        this.programSuperXbr = createProgramSuperXbr();
        applyScaleUniforms(this);

        // textures are created zeroed, so vram starts out black
        flushDepth();
      }
      else {
        alert("Error: Your browser does not appear to support WebGL.");
      }
    }

    loadImage(x, y, w, h, buffer) {
      flushVertexBuffer();

      // reads wrap around the right and bottom VRAM edges; each piece is
      // read into its place in rows of w pixels
      gl.pixelStorei(gl.PACK_ROW_LENGTH, w);
      for (const [sx, sy, vx, vy, pw, ph] of wrappedPieces(x, y, w, h)) {
        // blit from vram -> cache (4x -> native)
        gl_bindFramebuffer(READ_FRAMEBUFFER, fb_vram);
        gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_cache);
        gl_blitFramebuffer(scale * vx, scale * vy, scale * (vx + pw), scale * (vy + ph), vx, vy, vx + pw, vy + ph, COLOR_BUFFER_BIT, NEAREST);

        gl_bindFramebuffer(READ_FRAMEBUFFER, fb_cache);
        gl.pixelStorei(gl.PACK_SKIP_PIXELS, sx);
        gl.pixelStorei(gl.PACK_SKIP_ROWS, sy);
        gl.readPixels(vx, vy, pw, ph, RGBA, UNSIGNED_BYTE, view);
      }
      gl.pixelStorei(gl.PACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.PACK_SKIP_ROWS, 0);
      gl.pixelStorei(gl.PACK_ROW_LENGTH, 0);

      const size = w * h;
      for (let i = 0; i < size; ++i) {
        const data32 = transfer[i];
        let sbgr16 = 0;
        sbgr16 |= ((data32 >>> 24) & 0xff) ? 0x8000 : 0x0000;
        sbgr16 |= ((data32 >>> 19) & 0x1f) << 10;
        sbgr16 |= ((data32 >>> 11) & 0x1f) << 5;
        sbgr16 |= ((data32 >>> 3) & 0x1f) << 0;

        buffer[i] = sbgr16;
      }

      gl_bindFramebuffer(FRAMEBUFFER, null);
    }

    getVramState() {
      const buffer = new Uint16Array(1024 * 512);
      this.loadImage(0, 0, 1024, 512, buffer);
      return buffer;
    }

    setVramState(buffer) {
      this.storeImage({ x: 0, y: 0, w: 1024, h: 512, pixelCount: 1024 * 512, buffer });
    }

    moveImage(sx, sy, dx, dy, w, h) {
      this.seenRender = true;
      flushVertexBuffer();
      invalidateMaskDepth();

      const mask = (gpu.status >>> 11) & 3;
      if (mask) return this.moveImageMasked(sx, sy, dx, dy, w, h, mask);

      // blit from vram -> vramShadow
      gl_bindFramebuffer(READ_FRAMEBUFFER, fb_vram);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vramShadow);
      gl_blitFramebuffer(scale * sx, scale * sy, scale * (sx + w), scale * (sy + h), scale * dx, scale * dy, scale * (dx + w), scale * (dy + h), COLOR_BUFFER_BIT, NEAREST);

      // blit from vramShadow -> vram
      gl_bindFramebuffer(READ_FRAMEBUFFER, fb_vramShadow);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vram);
      gl_blitFramebuffer(scale * dx, scale * dy, scale * (dx + w), scale * (dy + h), scale * dx, scale * dy, scale * (dx + w), scale * (dy + h), COLOR_BUFFER_BIT, NEAREST);

      gl_bindFramebuffer(DRAW_FRAMEBUFFER, null);
      gl_bindFramebuffer(READ_FRAMEBUFFER, null);

      gl.activeTexture(gl.TEXTURE0 + 0);

    }

    // GP0(80h) with GP0(E6h) mask bits: set mask forces bit 15 on every
    // copied pixel, check mask keeps destination pixels that have it. Drawn
    // with a shader from vramShadow (synced over both areas), so overlapping
    // copies read the source as it was before the copy, like the blit path.
    // Clipped at the VRAM edge like the blits.
    moveImageMasked(sx, sy, dx, dy, w, h, mask) {
      w = Math.min(w, 1024 - sx, 1024 - dx);
      h = Math.min(h, 512 - sy, 512 - dy);
      if (w <= 0 || h <= 0) return;

      gl_bindFramebuffer(READ_FRAMEBUFFER, fb_vram);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vramShadow);
      syncRegion(sx, sy, w, h);
      syncRegion(dx, dy, w, h);

      const program = this.programCopy;
      gl.useProgram(program);
      gl.uniform2i(program.offset, scale * (sx - dx), scale * (sy - dy));
      gl.uniform1i(program.setMask, mask & 1);
      gl.uniform1i(program.checkMask, (mask >> 1) & 1);
      gl.bindVertexArray(program.vao);
      gl_disable(BLEND);
      gl.viewport(0, 0, vramWidth, vramHeight);
      gl_enable(gl.SCISSOR_TEST);
      gl.scissor(scale * dx, scale * dy, scale * w, scale * h);
      gl_bindTexture(TEXTURE_2D, vramShadow);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vram);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl_disable(gl.SCISSOR_TEST);
      gl_bindTexture(TEXTURE_2D, null);

      // blit from vram -> vramShadow
      const X1 = scale * dx, Y1 = scale * dy, X2 = scale * (dx + w), Y2 = scale * (dy + h);
      gl_bindFramebuffer(READ_FRAMEBUFFER, fb_vram);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vramShadow);
      gl_blitFramebuffer(X1, Y1, X2, Y2, X1, Y1, X2, Y2, COLOR_BUFFER_BIT, NEAREST);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, null);
      gl_bindFramebuffer(READ_FRAMEBUFFER, null);
    }

    storeImage(img) {
      this.seenRender = true;
      flushVertexBuffer();
      invalidateMaskDepth();

      const { x, y, w, h } = img;
      const pieces = wrappedPieces(x, y, w, h);

      // upload the raw 16-bit words to the staging texture at their VRAM
      // position; uploads wrap around the right and bottom VRAM edges, each
      // piece taken from its place in the caller's rows of w words
      gl_bindTexture(TEXTURE_2D, upload);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, w);
      for (const [sx, sy, vx, vy, pw, ph] of pieces) {
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, sx);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, sy);
        gl_texSubImage2D(TEXTURE_2D, 0, vx, vy, pw, ph, gl.RED_INTEGER, gl.UNSIGNED_SHORT, img.buffer);
      }
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

      // GP0(E6h): set mask forces bit 15, check mask keeps pixels that have
      // it; the check reads vramShadow, so bring the target area up to date
      const mask = (gpu.status >>> 11) & 3;
      if (mask & 2) {
        gl_bindFramebuffer(READ_FRAMEBUFFER, fb_vram);
        gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vramShadow);
        for (const [, , vx, vy, pw, ph] of pieces) syncRegion(vx, vy, pw, ph);
      }

      // convert to RGBA while drawing them into vram at 4x, then copy to
      // vramShadow
      const program = this.programUpload;
      gl.useProgram(program);
      gl.uniform1i(program.setMask, mask & 1);
      gl.uniform1i(program.checkMask, (mask >> 1) & 1);
      gl.activeTexture(gl.TEXTURE1);
      gl_bindTexture(TEXTURE_2D, vramShadow);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindVertexArray(program.vao);
      gl_disable(BLEND);
      gl.viewport(0, 0, vramWidth, vramHeight);
      gl_enable(gl.SCISSOR_TEST);
      for (const [, , vx, vy, pw, ph] of pieces) {
        gl.scissor(scale * vx, scale * vy, scale * pw, scale * ph);
        gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vram);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl_disable(gl.SCISSOR_TEST);
      gl_bindTexture(TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE1);
      gl_bindTexture(TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);

      gl_bindFramebuffer(READ_FRAMEBUFFER, fb_vram);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vramShadow);
      for (const [, , vx, vy, pw, ph] of pieces) {
        const X1 = scale * vx, Y1 = scale * vy, X2 = scale * (vx + pw), Y2 = scale * (vy + ph);
        gl_blitFramebuffer(X1, Y1, X2, Y2, X1, Y1, X2, Y2, COLOR_BUFFER_BIT, NEAREST);
      }

      gl_bindFramebuffer(FRAMEBUFFER, null);
    }

    setTransparencyMode(mode, program) {
      gl.useProgram(program);

      switch (mode & 0x7) {
        case 0: {
          gl_enable(BLEND);
          gl_blendEquationSeparate(FUNC_ADD, FUNC_ADD);
          gl_blendFuncSeparate(CONSTANT_ALPHA, CONSTANT_ALPHA, ONE, ZERO);
          gl_blendColor(0.0, 0.0, 0.0, 0.5);
        } break;
        case 1: {
          gl_enable(BLEND);
          gl_blendEquationSeparate(FUNC_ADD, FUNC_ADD);
          gl_blendFuncSeparate(CONSTANT_ALPHA, CONSTANT_ALPHA, ONE, ZERO);
          gl_blendColor(0.0, 0.0, 0.0, 1.0);
        } break;
        case 2: {
          gl_enable(BLEND);
          gl_blendEquationSeparate(gl.FUNC_REVERSE_SUBTRACT, FUNC_ADD);
          gl_blendFuncSeparate(ONE, ONE, ONE, ZERO);
        } break;
        case 3: {
          gl_enable(BLEND);
          gl_blendEquationSeparate(FUNC_ADD, FUNC_ADD);
          gl_blendFuncSeparate(gl.ONE_MINUS_CONSTANT_ALPHA, ONE, ONE, ZERO);
          gl_blendColor(0.0, 0.0, 0.0, 0.75);
        } break;
        case 4: {
          gl_disable(BLEND);
        } break;
      }
    }

    drawLine(data, c1, xy1, c2, xy2) {
      this.seenRender = true;
      this.updateDrawArea();

      var x1 = $gpu.daX + ((data[xy1] << 21) >> 21);
      var y1 = $gpu.daY + ((data[xy1] << 5) >> 21);
      var x2 = $gpu.daX + ((data[xy2] << 21) >> 21);
      var y2 = $gpu.daY + ((data[xy2] << 5) >> 21);
      if (outsideDrawArea(x1, y1, x2, y2, x1, y1)) return;
      if (largePrimitive(x1, y1, x2, y2, x1, y1)) return;

      c1 = getColor(data, c1);
      c2 = getColor(data, c2);

      touchArea(x1, y1, x2, y2, x1 + 1, y1 + 1, x2 + 1, y2 + 1);

      const vertexBuffer = getVertexBuffer(renderer, data);
      if (filtersActive) vertexBuffer.setPrimitive(0, 0, 0, 0, 0);

      var w = Math.abs(x1 - x2);
      var h = Math.abs(y1 - y2);

      var buffer = vertexBuffer;

      if (x1 !== x2 || y1 !== y2) {
        if (w >= h) {
          buffer.addVertex(x1, y1 + 1, 0, 0, c1);
          buffer.addVertex(x1, y1 + 0, 0, 0, c1);
          buffer.addVertex(x2, y2 + 0, 0, 0, c2);

          buffer.addVertex(x2, y2 + 0, 0, 0, c2);
          buffer.addVertex(x2, y2 + 1, 0, 0, c2);
          buffer.addVertex(x1, y1 + 1, 0, 0, c1);

        }
        else {
          buffer.addVertex(x1 + 0, y1, 0, 0, c1);
          buffer.addVertex(x1 + 1, y1, 0, 0, c1);
          buffer.addVertex(x2 + 1, y2, 0, 0, c2);

          buffer.addVertex(x2 + 1, y2, 0, 0, c2);
          buffer.addVertex(x2 + 0, y2, 0, 0, c2);
          buffer.addVertex(x1 + 0, y1, 0, 0, c1);
        }
      }
      else {
        buffer.addVertex(x2 + 0, y2 + 0, 0, 0, c2);
        buffer.addVertex(x2 + 1, y2 + 0, 0, 0, c2);
        buffer.addVertex(x2 + 0, y2 + 1, 0, 0, c2);

        buffer.addVertex(x2 + 0, y2 + 1, 0, 0, c2);
        buffer.addVertex(x2 + 1, y2 + 0, 0, 0, c2);
        buffer.addVertex(x2 + 1, y2 + 1, 0, 0, c2);
      }
    }

    drawTriangle(data, c1, xy1, c2, xy2, c3, xy3, tx, ty, uv1, uv2, uv3, cl) {
      this.seenRender = true;
      this.updateDrawArea();

      // integer (game) coordinates: culling and dirty tracking use these, as
      // the hardware does; the PGXP fraction is only added to the vertices
      // (keeping these small integers also avoids boxing doubles per call)
      const x1 = $gpu.daX + ((data[xy1] << 21) >> 21);
      const y1 = $gpu.daY + ((data[xy1] << 5) >> 21);
      const x2 = $gpu.daX + ((data[xy2] << 21) >> 21);
      const y2 = $gpu.daY + ((data[xy2] << 5) >> 21);
      const x3 = $gpu.daX + ((data[xy3] << 21) >> 21);
      const y3 = $gpu.daY + ((data[xy3] << 5) >> 21);

      if (outsideDrawArea(x1, y1, x2, y2, x3, y3)) return;
      if (largePrimitive(x1, y1, x2, y2, x3, y3)) return;

      c1 = getColor(data, c1);
      c2 = getColor(data, c2);
      c3 = getColor(data, c3);

      const u1 = ((data[uv1] >>> 0) & 255) + gpu.quadU;
      const v1 = ((data[uv1] >>> 8) & 255) + gpu.quadV;
      const u2 = ((data[uv2] >>> 0) & 255) + gpu.quadU;
      const v2 = ((data[uv2] >>> 8) & 255) + gpu.quadV;
      const u3 = ((data[uv3] >>> 0) & 255) + gpu.quadU;
      const v3 = ((data[uv3] >>> 8) & 255) + gpu.quadV;

      if (data[0] & 0x04000000) {
        syncTextureSource(cl,
          Math.min(u1, u2, u3), Math.max(u1, u2, u3),
          Math.min(v1, v2, v3), Math.max(v1, v2, v3));
      }
      touchArea(x1, y1, x2, y2, x3, y3);

      const vertexBuffer = getVertexBuffer(renderer, data);

      const buffer = vertexBuffer;
      if (filtersActive && (data[0] & 0x04000000)) {
        polygonUVLimits(data);
        buffer.setPrimitive(0, uvLimits[0], uvLimits[1], uvLimits[2], uvLimits[3]);
      }
      else if (filtersActive) buffer.setPrimitive(0, 0, 0, 0, 0);

      // PGXP: add the 1/16-pixel fraction carried from the GTE (polygons only)
      const pgxpFrac = gpu.pgxpFrac;
      if (pgxpFrac) {
        addPreciseVertices(buffer, pgxpFrac, x1, y1, xy1, u1, v1, c1, x2, y2, xy2, u2, v2, c2, x3, y3, xy3, u3, v3, c3, cl);
        return;
      }
      buffer.addVertex(x1, y1, u1, v1, c1, cl);
      buffer.addVertex(x2, y2, u2, v2, c2, cl);
      buffer.addVertex(x3, y3, u3, v3, c3, cl);
    }

    drawRectangle(data, tx, ty, cl) {
      this.seenRender = true;
      this.updateDrawArea();

      var x = $gpu.daX + ((data[1] << 21) >> 21);
      var y = $gpu.daY + ((data[1] << 5) >> 21);
      var c = getColor(data, 0, true);
      var w = (data[2] << 16) >> 16;
      var h = (data[2] >> 16);
      if (!w || !h) return;

      if (outsideDrawArea(x, y, x + w, y, x, y + h, x + w, y + h)) return;
      if (largePrimitive(x, y, x + w, y, x, y + h, x + w, y + h)) return;

      var tl = tx + 0;
      var tr = tx + w;
      if (gpu.txflip) {
        tl = tx + 1;
        tr = tx + 1 - w;
      }

      var tt = ty + 0;
      var tb = ty + h;
      if (gpu.tyflip) {
        tt = ty + 1;
        tb = ty + 1 - h;
      }

      if (data[0] & 0x04000000) {
        // texels sampled: unflipped tx .. tx+w-1, flipped tx-w+1 .. tx;
        // both are min(tl, tr) .. max(tl, tr) - 1
        syncTextureSource(cl,
          Math.min(tl, tr), Math.max(tl, tr) - 1,
          Math.min(tt, tb), Math.max(tt, tb) - 1);
      }
      touchArea(x, y, x + w, y + h);

      const vertexBuffer = getVertexBuffer(renderer, data);

      var buffer = vertexBuffer;
      if (filtersActive) buffer.setPrimitive(VERTEX_SPRITE,
        Math.min(tl, tr), Math.min(tt, tb), Math.max(tl, tr) - 1, Math.max(tt, tb) - 1);
      buffer.addVertex(x + 0, y + 0, tl, tt, c, cl);
      buffer.addVertex(x + w, y + 0, tr, tt, c, cl);
      buffer.addVertex(x + 0, y + h, tl, tb, c, cl);

      buffer.addVertex(x + w, y + 0, tr, tt, c, cl);
      buffer.addVertex(x + 0, y + h, tl, tb, c, cl);
      buffer.addVertex(x + w, y + h, tr, tb, c, cl);
    }

    fillRectangle(data) {
      flushVertexBuffer();
      invalidateMaskDepth();

      var x = (data[1] << 16) >>> 16;
      var y = (data[1] << 0) >>> 16;
      var w = (data[2] << 16) >>> 16;
      var h = (data[2] << 0) >>> 16;
      var c = (data[0] & 0x00f8f8f8);
      if (!w && !h) return;

      x = (x & 0x3f0);
      y = (y & 0x1ff);
      w = ((w & 0x3ff) + 15) & ~15;
      h = (h & 0x1ff);

      // fills wrap around the right and bottom edges of VRAM, so split into
      // up to four rectangles
      const w1 = Math.min(w, 1024 - x), w2 = w - w1;
      const h1 = Math.min(h, 512 - y), h2 = h - h1;
      clearRect(c, x, y, w1, h1);
      clearRect(c, 0, y, w2, h1);
      clearRect(c, x, 0, w1, h2);
      clearRect(c, 0, 0, w2, h2);
    }

    updateDrawArea() {
      if ($gpu.daM) {
        flushVertexBuffer();
        flushDepth();
        $gpu.daM = false;

        $gpu.clipL = $gpu.daL;
        $gpu.clipT = $gpu.daT;
        $gpu.clipR = $gpu.daR;
        $gpu.clipB = $gpu.daB;
      }
    }

    setDrawAreaOF(x, y) {
      $gpu.daX = x;
      $gpu.daY = y;
    }

    setDrawAreaTL(x, y) {
      $gpu.daL = x;
      $gpu.daT = y;

      $gpu.daM = true;
    }

    setDrawAreaBR(x, y) {
      $gpu.daR = x;
      $gpu.daB = y;

      $gpu.daM = true;
    }

    onVBlankEnd() {
    }

    onVBlankBegin() {
      ++this.fpsCounter;
      if (this.seenRender) {
        flushVertexBuffer();
        flushDepth();

        ++this.fpsRenderCounter;
        this.seenRender = false;
      }
      else return;


      if (desiredScale() !== scale) changeRenderScale(desiredScale());
      latchFilters(this);

      this.programDisplay = getDisplayProgram(this, settings.fmvFilter | 0, screenFilterActive(0) ? settings.screenFilter | 0 : 0);
      this.setTransparencyMode(4, this.programDisplay);

      const area = gpu.getDisplayArea();

      switch (this.mode) {
        case 'clut4':
          showDisplay(this, 3);
          break;
        case 'clut8':
          showDisplay(this, 2);
          break;
        case 'draw':
          showDisplay(this, 6);
          break;
        case 'page2': // display-area and draw-area
          showDisplay(this, 7);
          break;
        case 'disp':
          const overscanx = settings.overscan * area.w;
          const overscany = settings.overscan * area.h;

          area.x += (overscanx >> 1);
          area.y += (overscany >> 1);
          area.w -= (overscanx >> 0);
          area.h -= (overscany >> 0);
          showDisplay(this, 0, area);
          break;
      }
    }

    // VRAM render scale (4 or 8)
    getScale() {
      return scale;
    }

    setMode(mode) {
      this.mode = mode;
      this.seenRender = true;
    }
  }

  function getColor(data, index = 0, forceFlat = false) {
    const mask = forceFlat || (data[0] & 0x10000000) ? 0x00f8f8f8 : 0x00ffffff;
    return (data[0] & 0xff000000) | (data[index] & mask);
  }

  // split a native rectangle that may run past the right/bottom VRAM edge
  // into the up to four pieces it wraps into:
  // [offset x, offset y in the rectangle, vram x, vram y, width, height]
  function wrappedPieces(x, y, w, h) {
    const w1 = Math.min(w, 1024 - x), w2 = w - w1;
    const h1 = Math.min(h, 512 - y), h2 = h - h1;
    const pieces = [[0, 0, x, y, w1, h1]];
    if (w2 > 0) pieces.push([w1, 0, 0, y, w2, h1]);
    if (h2 > 0) pieces.push([0, h1, x, 0, w1, h2]);
    if (w2 > 0 && h2 > 0) pieces.push([w1, h1, 0, 0, w2, h2]);
    return pieces;
  }

  // fill a native-coordinate rectangle of vram and vramShadow with a 15-bit
  // colour (0x00bbggrr, bit 15 clear) using scissored clears at 4x scale;
  // both are written, so the shadow stays in sync for the dirty-cell tracking
  const fillColor = new Float32Array(4);
  function clearRect(c, x, y, w, h) {
    if (w <= 0 || h <= 0) return;
    fillColor[0] = ((c >>> 0) & 0xff) / 255;
    fillColor[1] = ((c >>> 8) & 0xff) / 255;
    fillColor[2] = ((c >>> 16) & 0xff) / 255;
    fillColor[3] = 0;

    gl_enable(gl.SCISSOR_TEST);
    gl.scissor(scale * x, scale * y, scale * w, scale * h);
    gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vram);
    gl.clearBufferfv(gl.COLOR, 0, fillColor);
    gl_bindFramebuffer(DRAW_FRAMEBUFFER, null);
    gl_disable(gl.SCISSOR_TEST);
  }

  function flushDepth() {
    gl_enable(gl.DEPTH_TEST);
    gl_bindFramebuffer(FRAMEBUFFER, fb_vram);
    gl.clearDepth(0.0);
    if (area) {
      gl_enable(gl.SCISSOR_TEST);
      gl.scissor(0, scale * area.y, scale * area.w, scale * area.h);
    }
    gl.clear(gl.DEPTH_BUFFER_BIT);
    if (area) gl_disable(gl.SCISSOR_TEST);
    gl_bindFramebuffer(FRAMEBUFFER, null);

    primitiveId = 1;
    maskDepthValid = false;
    gl_disable(gl.DEPTH_TEST);
  }

  function flushBuffer(vertexBuffer, mode) {
    if (vertexBuffer.size()) {
      gl_enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.depthFunc(gl.GREATER);
      const program = getRendererProgram(renderer, ($maskMode & 2) !== 0, textureFilter, spriteFilter);
      renderer.setTransparencyMode(mode, program); // also binds the program
      // uniforms are program state: only set them when they change
      const fullRes = settings.fullResTextures !== false ? 1 : 0, setMask = $maskMode & 1;
      const state = (setMask << 0) | (fullRes << 1) | (textureFilter << 2) | (spriteFilter << 5);
      if (program.uniformState !== state) {
        program.uniformState = state;
        gl.uniform1i(program.setMask, setMask);
        gl.uniform1i(program.fullResTextures, fullRes);
        gl.uniform1i(program.textureFilter, textureFilter);
        gl.uniform1i(program.spriteFilter, spriteFilter);
      }
      gl.viewport(0, 0, vramWidth, vramHeight); // texture dimensions

      gl.bindVertexArray(program.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, renderer.renderBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, vertexBuffer, gl.STREAM_DRAW, vertexBuffer.base(), vertexBuffer.bytes());

      gl_bindFramebuffer(FRAMEBUFFER, fb_vram);

      // clip to the draw area (inclusive, native coords) at 4x vram scale;
      // scissor must be off again before any blit or clear
      gl_enable(gl.SCISSOR_TEST);
      gl.scissor(
        scale * $gpu.clipL,
        scale * $gpu.clipT,
        scale * Math.max(0, $gpu.clipR - $gpu.clipL + 1),
        scale * Math.max(0, $gpu.clipB - $gpu.clipT + 1));

      gl_bindTexture(TEXTURE_2D, upload);
      gl.drawArrays(gl.TRIANGLES, 0, vertexBuffer.size());

      gl_disable(gl.SCISSOR_TEST);
      gl_bindFramebuffer(FRAMEBUFFER, null);
      vertexBuffer.reset();
      gl_disable(gl.DEPTH_TEST);
    }
  }

  // only called by primitives
  let $mode = 4;
  // samePacket is set for the second pass of a semi-transparent textured
  // primitive; it needs a new depth id but is still the same packet
  // primitive ids are vertex shorts used as depth; before one would exceed
  // 32767, draw what is queued and restart at 1 with a cleared depth buffer
  // (everything with an older id is then already in vram, so order holds)
  const MAX_PRIMITIVE_ID = 32767;
  const nextPrimitive = (samePacket = false) => {
    if (++primitiveId > MAX_PRIMITIVE_ID) {
      flushVertexBuffer();
      flushDepth();
    }
    if (!samePacket) commitPacketArea();
  }
  const getVertexBuffer = (renderer, data) => {
    updateMaskMode();

    let mode = (data[0] & 0x02000000) ? ((gpu.status >> 5) & 3) : 4;

    if (mode !== 4 && mode !== $mode) {
      flushVertexBuffer();
      $mode = mode;
    }
    if ($maskMode & 2) {
      // check mask: an earlier pixel with bit 15 must block later ones, so
      // draw strictly in submission order: opaque primitives forwards, and a
      // flush whenever the stream switches between opaque and semi-transparent
      if (mode === 4) mode = 5;
      if (mode !== $lastMode) flushVertexBuffer();
      ensureMaskDepth();
    }
    $lastMode = mode;

    const buffer = renderer.buffers[mode];
    // callers add at most 6 vertices (a rectangle or a line)
    if (!buffer.canHold(6)) flushVertexBuffer();
    return buffer;
  }

  const flushVertexBuffer = () => {
    flushBuffer(renderer.buffers[4], 4);
    flushBuffer(renderer.buffers[5], 4);
    flushBuffer(renderer.buffers[$mode], $mode);
  }

  // the filter settings take effect at vblank, so all batches of a frame
  // use the same shader variant and vertex layout; whatever is still queued
  // is drawn with the old ones first
  const latchFilters = renderer => {
    const tf = settings.textureFilter | 0, sf = settings.spriteFilter | 0;
    if (tf === textureFilter && sf === spriteFilter) return;
    for (let mode = 0; mode < 6; ++mode) flushBuffer(renderer.buffers[mode], Math.min(mode, 4));
    textureFilter = tf;
    spriteFilter = sf;
    const active = !!(tf | sf);
    if (active !== filtersActive) {
      filtersActive = active;
      for (const buffer of renderer.buffers) buffer.setStride(active ? 36 : 28);
    }
  }

  // ---- GP0(E6h) mask bits for drawing ----
  //
  // set mask (bit 0) is a shader uniform forcing alpha (VRAM bit 15) to 1.
  // check mask (bit 1) uses the depth buffer: pixels with bit 15 set get
  // depth 1.0, above every primitive id, so the GREATER test rejects any
  // later fragment there. Existing bit-15 pixels are marked by a depth pass
  // over the draw area (ensureMaskDepth); pixels drawn with bit 15 while
  // check mask is on mark themselves (CHECK_MASK shader variant). The marks
  // are rebuilt whenever depth is cleared or VRAM changes underneath.
  let $maskMode = 0;
  let $lastMode = 4;
  let maskDepthValid = false;

  const updateMaskMode = () => {
    const mask = (gpu.status >>> 11) & 3;
    if (mask === $maskMode) return;
    flushVertexBuffer();
    // leaving check mask: drop the depth marks so masked pixels can be drawn
    if (($maskMode & 2) && !(mask & 2)) flushDepth();
    $maskMode = mask;
  }

  // vram changed outside primitive drawing (upload, copy, fill)
  const invalidateMaskDepth = () => {
    maskDepthValid = false;
  }

  const ensureMaskDepth = () => {
    if (maskDepthValid) return;
    flushVertexBuffer();
    flushDepth();

    const l = $gpu.clipL, t = $gpu.clipT;
    const w = $gpu.clipR - l + 1, h = $gpu.clipB - t + 1;
    if (w > 0 && h > 0) {
      // the pass reads vramShadow, so bring the draw area up to date
      gl_bindFramebuffer(READ_FRAMEBUFFER, fb_vram);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vramShadow);
      syncRegion(l, t, w, h);

      const program = renderer.programMaskDepth;
      gl.useProgram(program);
      gl.bindVertexArray(program.vao);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, fb_vram);
      gl.viewport(0, 0, vramWidth, vramHeight);
      gl_enable(gl.SCISSOR_TEST);
      gl.scissor(scale * l, scale * t, scale * w, scale * h);
      gl_enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.ALWAYS);
      gl.depthMask(true);
      gl.colorMask(false, false, false, false);
      gl_disable(BLEND);
      gl_bindTexture(TEXTURE_2D, vramShadow);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.colorMask(true, true, true, true);
      gl_disable(gl.DEPTH_TEST);
      gl_disable(gl.SCISSOR_TEST);
      gl_bindFramebuffer(DRAW_FRAMEBUFFER, null);
      gl_bindFramebuffer(READ_FRAMEBUFFER, null);
    }
    maskDepthValid = true;
  }

  const getDisplayArrays = ({ x, y, w, h }) => {
    vertexBuffer.addVertex(0, 0, x + 0, y + 0);
    vertexBuffer.addVertex(1024, 0, x + w, y + 0);
    vertexBuffer.addVertex(0, 512, x + 0, y + h);

    vertexBuffer.addVertex(0, 512, x + 0, y + h);
    vertexBuffer.addVertex(1024, 0, x + w, y + 0);
    vertexBuffer.addVertex(1024, 512, x + w, y + h);

    return vertexBuffer.view();
  }

  // ---- screen filter ----
  //
  // A 2D upscaler over the native display pixels: xBR in the display shader,
  // or Super-xBR in passes over offscreen textures (one doubling per pass
  // group). At quality 1 the whole picture is filtered and the canvas is
  // drawn at 4x so the result is not lost to CSS scaling. Above quality 1
  // the output is quality x native, and only pixels whose VRAM block is one
  // colour (sprites, 2D, uploads) take the filtered result; blocks with
  // render-scale detail (polygon edges, shading) keep the rendered pixels.
  const SCREEN_FILTER_Q1_SCALE = 4;
  const screenFilterActive = displayMode => (settings.screenFilter | 0) > 0 && (displayMode === 0 || displayMode === 1);

  const fb_screen = gl_createFramebuffer();
  let screenTextures = null;

  // native pixels + block mask (n), first diagonal pass (d), and per
  // doubling the orthogonal (o) and realign (r) results; the next
  // doubling's diagonal pass reuses the previous o. Doublings that would
  // exceed this GPU's texture or viewport limit are dropped (the result is
  // then sampled bilinearly).
  const ensureScreenTextures = (w, h, wanted) => {
    const max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), maxViewport[0], maxViewport[1]);
    let levels = wanted;
    while (levels > 1 && (Math.max(w, h) << levels) > max) --levels;
    if (screenTextures && screenTextures.w === w && screenTextures.h === h && screenTextures.levels === levels) return screenTextures;
    if (screenTextures) for (const t of screenTextures.list) gl.deleteTexture(t);
    const make = (tw, th) => {
      const t = createAndBindTexture();
      gl.texParameteri(TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl_texImage2D(TEXTURE_2D, 0, RGBA, tw, th, 0, RGBA, UNSIGNED_BYTE, null);
      return t;
    };
    const n = make(w, h), d = make(w, h);
    const list = [n, d], o = [], r = [];
    for (let k = 1; k <= levels; ++k) {
      o.push(make(w << k, h << k));
      r.push(make(w << k, h << k));
    }
    list.push(...o, ...r);
    gl_bindTexture(TEXTURE_2D, null);
    return screenTextures = { w, h, levels, n, d, o, r, list };
  }

  // runs the screen filter passes for the display area; returns the native
  // texture with the block mask and, for Super-xBR, the upscaled result
  const runScreenFilter = (renderer, area, superXbr, levels) => {
    const w = area.w, h = area.h;
    const t = ensureScreenTextures(w, h, levels);
    const program = renderer.programSuperXbr;
    gl.useProgram(program);
    gl.bindVertexArray(program.vao);
    gl.uniform4i(program.displayArea, area.x, area.y, area.x + w - 1, area.y + h - 1);
    gl_bindFramebuffer(FRAMEBUFFER, fb_screen);

    const pass = (n, target, tw, th, source, original = null) => {
      gl_framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, target, 0);
      gl.viewport(0, 0, tw, th);
      gl.uniform1i(program.pass, n);
      gl.activeTexture(gl.TEXTURE1);
      gl_bindTexture(TEXTURE_2D, original);
      gl.activeTexture(gl.TEXTURE0);
      gl_bindTexture(TEXTURE_2D, source);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    // native pixels, then per doubling: diagonal, orthogonal, realign
    pass(0, t.n, w, h, vram);
    let result = null;
    if (superXbr) {
      let input = t.n, diagonal = t.d;
      for (let k = 0; k < t.levels; ++k) {
        const iw = w << k, ih = h << k;
        pass(1, diagonal, iw, ih, input);
        pass(2, t.o[k], 2 * iw, 2 * ih, diagonal, input);
        pass(3, t.r[k], 2 * iw, 2 * ih, t.o[k]);
        input = t.r[k];
        diagonal = t.o[k];
      }
      result = input;
    }

    gl_framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, null, 0);
    gl_bindFramebuffer(FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE1);
    gl_bindTexture(TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl_bindTexture(TEXTURE_2D, null);
    return { mask: t.n, result };
  }

  const showDisplay = (renderer, mode, region = { x: 0, y: 0, w: 1024, h: 512 }) => {
    const program = renderer.programDisplay;
    const area = gpu.getDisplayArea();
    const screenFilter = screenFilterActive(mode) ? (settings.screenFilter | 0) : 0;
    const hybrid = settings.quality > 1;
    // output scale: quality, or 4x at quality 1; one doubling per factor 2
    const outScale = (screenFilter && !hybrid) ? SCREEN_FILTER_Q1_SCALE : settings.quality;
    const screen = (screenFilter && mode === 0) ? runScreenFilter(renderer, area, screenFilter === 2, Math.log2(outScale)) : null;
    if ((canvas.width !== region.w * outScale) || (canvas.height !== region.h * outScale)) {
      canvas.width = region.w * outScale;
      canvas.height = region.h * outScale;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);

    gl.useProgram(program);
    gl.uniform4i(program.displayArea, area.x, area.y, area.x + area.w - 1, area.y + area.h - 1);
    gl.uniform1i(program.mode, mode);
    gl.uniform1i(program.tvEffect, settings.tvEffect ? 1 : 0);
    gl.uniform1i(program.screenHybrid, hybrid ? 1 : 0);
    gl.uniform4i(program.drawArea, $gpu.daL, $gpu.daT, $gpu.daR, $gpu.daB);

    gl_bindFramebuffer(FRAMEBUFFER, null);

    gl.bindVertexArray(program.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, renderer.displayBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, getDisplayArrays(region), gl.STREAM_DRAW);

    if (screen) {
      gl.activeTexture(gl.TEXTURE1);
      gl_bindTexture(TEXTURE_2D, screen.result);
      gl.activeTexture(gl.TEXTURE2);
      gl_bindTexture(TEXTURE_2D, screen.mask);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl_bindTexture(TEXTURE_2D, vram);

    gl.drawArrays(gl.TRIANGLES, 0, 6);

    if (screen) {
      gl.activeTexture(gl.TEXTURE1);
      gl_bindTexture(TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE2);
      gl_bindTexture(TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
    }
    vertexBuffer.reset();

    updateAmbilight();
  }

  // the ambilight is a full-size copy of the display behind it; when it is
  // switched off the copy is skipped, the canvas hidden and its memory freed
  const updateAmbilight = () => {
    const target = ambilight.canvas;
    const enabled = settings.ambilight !== false;
    if (target.hidden === enabled) target.hidden = !enabled;

    if (!enabled) {
      if (target.width || target.height) target.width = target.height = 0;
      return;
    }
    if (!canvas.width || !canvas.height) return;
    if (target.width !== canvas.width || target.height !== canvas.height) {
      target.width = canvas.width;
      target.height = canvas.height;
      ambilight.imageSmoothingEnabled = false; // resizing resets context state
    }
    ambilight.drawImage(canvas, 0, 0);
  }

  // Vertex layout, shared by both programs (see createVertexBuffer):
  //   0 position x, y, z (float32; x/y may be sub-pixel with PGXP, z = primitiveId)
  //  12 texcoord u, v (int16)   16 color (4 x u8)   20 twin (4 x u8)
  //  24 clut (u16)              26 tmode (u8)       27 flags (u8, bit 0 = sprite)
  //  28 uv limits umin, vmin, umax, vmax (int16, inclusive texel range)
  // Positions are floats so sub-pixel vertices need no shader change.
  const vertexStride = 36;

  // attribute layout lives in a VAO per program, bound to that program's own
  // vertex buffer; attributes the linker optimised out (location -1) are skipped
  const createVertexArray = (program, buffer, attributes, stride = vertexStride) => {
    program.vao = gl.createVertexArray();
    gl.bindVertexArray(program.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [name, size, type, normalized, offset] of attributes) {
      const pos = gl_getAttribLocation(program, name);
      if (pos < 0) continue;
      gl_enableVertexAttribArray(pos);
      gl_vertexAttribPointer(pos, size, type, normalized, stride, offset);
    }
    gl.bindVertexArray(null);
  }
  const getDisplayProgram = (renderer, fmvFilter, screenFilter) => {
    const key = `${fmvFilter},${screenFilter}`;
    let program = renderer.displayPrograms.get(key);
    if (!program) {
      const defines = [[null, 'FMV_SMOOTH', 'FMV_XBR'][fmvFilter], [null, 'SCREEN_XBR', 'SCREEN_SUPER_XBR'][screenFilter]].filter(Boolean);
      if (defines.length) defines.push('DISPLAY_FILTERS');
      program = createProgramDisplay(renderer.displayBuffer, defines);
      renderer.displayPrograms.set(key, program);
      setScaleUniforms(program);
    }
    return program;
  }

  const createProgramDisplay = (displayBuffer, defines = []) => {
    const program = createProgramFromScripts(gl, 'vertex', 'displayScreen', defines);
    gl.useProgram(program);

    program.displayArea = gl_getUniformLocation(program, "u_disp");
    program.mode = gl_getUniformLocation(program, "u_mode");
    program.tvEffect = gl_getUniformLocation(program, "u_tv_effect");
    program.screenHybrid = gl_getUniformLocation(program, "u_screenHybrid");
    gl.uniform1i(gl_getUniformLocation(program, "u_screen"), 1);
    gl.uniform1i(gl_getUniformLocation(program, "u_screenMask"), 2);
    program.drawArea = gl_getUniformLocation(program, "u_draw");

    createVertexArray(program, displayBuffer, [
      ['a_position', 3, gl.FLOAT, false, 0],
      ['a_texcoord', 2, gl.SHORT, false, 12],
    ]);

    return program;
  }

  // pixel shader variant for the render scale, check mask and the
  // texture/sprite filters: each
  // filter's code is only compiled in when one of the two settings uses it,
  // since a shader holding every filter is slower even for nearest.
  // Variants are compiled on first use and kept.
  const filterDefine = f => [null, 'FILTER_BILINEAR', 'FILTER_BILINEAR', 'FILTER_XBR', 'FILTER_MMPX', 'FILTER_BICUBIC'][f] || null;
  const getRendererProgram = (renderer, checkMask, textureFilter, spriteFilter) => {
    const key = (checkMask ? 1 : 0) | (textureFilter << 1) | (spriteFilter << 4) | (scaleShift << 7);
    let program = renderer.rendererPrograms.get(key);
    if (!program) {
      const defines = new Set([`VRAM_SCALE_SHIFT ${scaleShift}`]);
      if (checkMask) defines.add('CHECK_MASK');
      for (const f of [textureFilter, spriteFilter]) {
        const d = filterDefine(f);
        if (d) defines.add('TEXTURE_FILTERS').add(d);
      }
      program = createProgramRenderer(renderer.renderBuffer, [...defines]);
      renderer.rendererPrograms.set(key, program);
      setScaleUniforms(program);
    }
    return program;
  }

  const createProgramRenderer = (renderBuffer, defines = []) => {
    const program = createProgramFromScripts(gl, 'pixel', 'videoram', defines);
    // filter variants read the 36-byte vertices with the filter data; the
    // others the 28-byte ones (flags and UV limits then read as 0)
    const full = defines.includes('TEXTURE_FILTERS');
    gl.useProgram(program);
    program.setMask = gl_getUniformLocation(program, 'u_setMask');
    program.fullResTextures = gl_getUniformLocation(program, 'u_fullResTextures');
    program.textureFilter = gl_getUniformLocation(program, 'u_textureFilter');
    program.spriteFilter = gl_getUniformLocation(program, 'u_spriteFilter');

    createVertexArray(program, renderBuffer, [
      ['a_position', 3, gl.FLOAT, false, 0],
      ['a_texcoord', 2, gl.SHORT, false, 12],
      ['a_color', 4, UNSIGNED_BYTE, true, 16],
      ['a_twin', 4, UNSIGNED_BYTE, false, 20],
      ['a_clut', 1, gl.SHORT, false, 24],
      ['a_tmode', 1, gl.BYTE, false, 26],
      ...(full ? [
        ['a_flags', 1, UNSIGNED_BYTE, false, 27],
        ['a_uvLimits', 4, gl.SHORT, false, 28],
      ] : []),
    ], full ? 36 : 28);

    return program;
  }

  // converts uploaded 16-bit VRAM words to RGBA; draws a single triangle
  // from gl_VertexID, so its VAO has no attributes
  const createProgramUpload = () => {
    const program = createProgramFromScripts(gl, 'vramUploadVertex', 'vramUpload');
    gl.useProgram(program);
    gl.uniform1i(gl_getUniformLocation(program, 'u_source'), 0);
    gl.uniform1i(gl_getUniformLocation(program, 'u_dest'), 1);
    program.setMask = gl_getUniformLocation(program, 'u_setMask');
    program.checkMask = gl_getUniformLocation(program, 'u_checkMask');
    program.vao = gl.createVertexArray();
    return program;
  }

  // the render scale as seen by the shaders
  const setScaleUniforms = program => {
    gl.useProgram(program);
    const s = gl_getUniformLocation(program, 'u_scale');
    const shift = gl_getUniformLocation(program, 'u_scaleShift');
    if (s) gl.uniform1i(s, scale);
    if (shift) gl.uniform1i(shift, scaleShift);
  }
  const applyScaleUniforms = renderer => {
    for (const program of renderer.rendererPrograms.values()) setScaleUniforms(program);
    setScaleUniforms(renderer.programUpload);
    for (const program of renderer.displayPrograms.values()) setScaleUniforms(program);
    setScaleUniforms(renderer.programSuperXbr);
  }

  // VRAM -> VRAM copy honouring the mask bits
  const createProgramCopy = () => {
    const program = createProgramFromScripts(gl, 'vramUploadVertex', 'vramCopy');
    gl.useProgram(program);
    gl.uniform1i(gl_getUniformLocation(program, 'u_vram'), 0);
    program.offset = gl_getUniformLocation(program, 'u_offset');
    program.setMask = gl_getUniformLocation(program, 'u_setMask');
    program.checkMask = gl_getUniformLocation(program, 'u_checkMask');
    program.vao = gl.createVertexArray();
    return program;
  }

  // screen filter passes (native pixels, Super-xBR); draws a single
  // triangle from gl_VertexID
  const createProgramSuperXbr = () => {
    const program = createProgramFromScripts(gl, 'vramUploadVertex', 'superXbr');
    gl.useProgram(program);
    gl.uniform1i(gl_getUniformLocation(program, 'u_source'), 0);
    gl.uniform1i(gl_getUniformLocation(program, 'u_original'), 1);
    program.pass = gl_getUniformLocation(program, 'u_pass');
    program.displayArea = gl_getUniformLocation(program, 'u_disp');
    program.vao = gl.createVertexArray();
    return program;
  }

  // marks VRAM pixels with bit 15 set in the depth buffer (check mask)
  const createProgramMaskDepth = () => {
    const program = createProgramFromScripts(gl, 'vramUploadVertex', 'vramMaskDepth');
    gl.useProgram(program);
    gl.uniform1i(gl_getUniformLocation(program, 'u_vram'), 0);
    program.vao = gl.createVertexArray();
    return program;
  }

  const createAndBindTexture = () => {
    const texture = gl.createTexture();
    gl_bindTexture(TEXTURE_2D, texture);
    gl.texParameteri(TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(TEXTURE_2D, gl.TEXTURE_MIN_FILTER, NEAREST);
    gl.texParameteri(TEXTURE_2D, gl.TEXTURE_MAG_FILTER, NEAREST);
    return texture;
  }

  const createDepthComponent = (width, height) => {
    const texture = createAndBindTexture();
    gl_texImage2D(TEXTURE_2D, 0, gl.DEPTH_COMPONENT16, width, height, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_SHORT, null);
    gl_bindTexture(TEXTURE_2D, null);
    return texture;
  }

  // ---- VRAM textures and the render scale ----
  //
  // VRAM is rendered at 4x, or at 8x (8192x4096) for quality 8 when the GPU
  // supports textures, renderbuffers and viewports that large. 8x needs about
  // 320 MB of GPU memory (two RGBA8 textures and a 16-bit depth buffer) against
  // 80 MB at 4x. If the GPU refuses the allocation, 8x is not offered again.
  const maxViewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  let allow8x = gl.getParameter(gl.MAX_TEXTURE_SIZE) >= 8192 &&
    gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) >= 8192 &&
    maxViewport[0] >= 8192 && maxViewport[1] >= 4096;
  const desiredScale = () => (allow8x && settings.quality >= 8) ? 8 : 4;
  // maxQuality is not saved with the settings: it belongs to this GPU
  const setMaxQuality = max => {
    Object.defineProperty(settings, 'maxQuality', { value: max, writable: true, enumerable: false, configurable: true });
    if (settings.quality > max) settings.quality = max;
    settings.updateQuality?.();
  }
  const disallow8x = () => {
    allow8x = false;
    setMaxQuality(4);
  }
  setMaxQuality(allow8x ? 8 : 4);

  let vram, vramDepth, vramShadow;
  // attachments are framebuffer state: they only change when the render
  // scale does; everything else only binds the framebuffers
  const fb_vram = gl_createFramebuffer();
  const fb_vramShadow = gl_createFramebuffer();

  // VRAM, depth and shadow textures at render scale n, or null when the GPU
  // cannot provide them (nothing is left allocated then)
  const createVramTextures = n => {
    for (let i = 0; i < 16 && gl.getError() !== gl.NO_ERROR; ++i) { }
    const w = 1024 * n, h = 512 * n;
    const color = createAndBindTexture();
    gl_texImage2D(TEXTURE_2D, 0, RGBA, w, h, 0, RGBA, UNSIGNED_BYTE, null);
    const depth = createDepthComponent(w, h);
    const shadow = createAndBindTexture();
    gl_texImage2D(TEXTURE_2D, 0, RGBA, w, h, 0, RGBA, UNSIGNED_BYTE, null);
    gl_bindTexture(TEXTURE_2D, null);

    const fb = gl_createFramebuffer();
    gl_bindFramebuffer(FRAMEBUFFER, fb);
    gl_framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, color, 0);
    gl_framebufferTexture2D(FRAMEBUFFER, gl.DEPTH_ATTACHMENT, TEXTURE_2D, depth, 0);
    let ok = gl.checkFramebufferStatus(FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl_framebufferTexture2D(FRAMEBUFFER, gl.DEPTH_ATTACHMENT, TEXTURE_2D, null, 0);
    gl_framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, shadow, 0);
    ok = ok && gl.checkFramebufferStatus(FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE && gl.getError() === gl.NO_ERROR;
    gl_bindFramebuffer(FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    if (ok) return { color, depth, shadow };
    gl.deleteTexture(color); gl.deleteTexture(depth); gl.deleteTexture(shadow);
    return null;
  }

  const attachVramTextures = (t, n) => {
    vram = t.color; vramDepth = t.depth; vramShadow = t.shadow;
    gl_bindFramebuffer(FRAMEBUFFER, fb_vram);
    gl_framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, vram, 0);
    gl_framebufferTexture2D(FRAMEBUFFER, gl.DEPTH_ATTACHMENT, TEXTURE_2D, vramDepth, 0);
    gl_bindFramebuffer(FRAMEBUFFER, fb_vramShadow);
    gl_framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, vramShadow, 0);
    gl_bindFramebuffer(FRAMEBUFFER, null);
    scale = n;
    scaleShift = Math.log2(n);
    vramWidth = 1024 * n;
    vramHeight = 512 * n;
  }

  {
    let n = desiredScale(), t = createVramTextures(n);
    if (!t && n !== 4) { disallow8x(); n = 4; t = createVramTextures(4); }
    attachVramTextures(t, n);
  }

  // switch the render scale at runtime: the current VRAM (and shadow) is
  // scaled into new textures, so nothing drawn is lost
  const changeRenderScale = n => {
    flushVertexBuffer();
    const t = createVramTextures(n);
    if (!t) { if (n === 8) disallow8x(); return; }

    const tmp = gl_createFramebuffer();
    gl_bindFramebuffer(DRAW_FRAMEBUFFER, tmp);
    for (const [src, dst] of [[fb_vram, t.color], [fb_vramShadow, t.shadow]]) {
      gl_framebufferTexture2D(DRAW_FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, dst, 0);
      gl_bindFramebuffer(READ_FRAMEBUFFER, src);
      gl_blitFramebuffer(0, 0, vramWidth, vramHeight, 0, 0, 1024 * n, 512 * n, COLOR_BUFFER_BIT, NEAREST);
    }
    gl_bindFramebuffer(READ_FRAMEBUFFER, null);
    gl_bindFramebuffer(DRAW_FRAMEBUFFER, null);
    gl.deleteFramebuffer(tmp);

    const old = [vram, vramDepth, vramShadow];
    attachVramTextures(t, n);
    old.forEach(texture => gl.deleteTexture(texture));
    applyScaleUniforms(renderer);
    flushDepth(); // the new depth buffer starts cleared (and mask depth is rebuilt)
  }

  // native-resolution staging texture for readbacks
  const cache = createAndBindTexture();
  gl_texImage2D(TEXTURE_2D, 0, RGBA, 1024, 512, 0, RGBA, UNSIGNED_BYTE, null);

  // native-resolution staging texture for uploads, raw 16-bit VRAM words
  const upload = createAndBindTexture();
  gl_texImage2D(TEXTURE_2D, 0, gl.R16UI, 1024, 512, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, null);

  const fb_cache = gl_createFramebuffer();
  gl_bindFramebuffer(FRAMEBUFFER, fb_cache);
  gl_framebufferTexture2D(FRAMEBUFFER, COLOR_ATTACHMENT0, TEXTURE_2D, cache, 0);
  gl_bindFramebuffer(FRAMEBUFFER, null);




  renderer = new WebGLRenderer();
  const [drawLine, drawTriangle, drawRectangle] = ['drawLine', 'drawTriangle', 'drawRectangle'].map(key => renderer[key].bind(renderer));
  const flippedQuad = (data, xy0, xy1, xy2, uv0, uv1, uv2) => {
    const x0 = (data[xy0] << 21) >> 21, y0 = (data[xy0] << 5) >> 21;
    const x1 = (data[xy1] << 21) >> 21, y1 = (data[xy1] << 5) >> 21;
    const x2 = (data[xy2] << 21) >> 21, y2 = (data[xy2] << 5) >> 21;
    const u0 = data[uv0] & 255, v0 = (data[uv0] >>> 8) & 255;
    const u1 = data[uv1] & 255, v1 = (data[uv1] >>> 8) & 255;
    const u2 = data[uv2] & 255, v2 = (data[uv2] >>> 8) & 255;

    gpu.quadU = gpu.quadV = 0;

    const xyArea = (x2 - x1) * (y0 - y2) - (y2 - y1) * (x0 - x2);
    const uvArea = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
    if (!xyArea || !uvArea) return;

    const sign = Math.sign(xyArea);
    const dudx = sign * -((y1 - y0) * u2 + (y2 - y1) * u0 + (y0 - y2) * u1);
    const dvdx = sign * -((y1 - y0) * v2 + (y2 - y1) * v0 + (y0 - y2) * v1);
    const dudy = sign * ((x1 - x0) * u2 + (x2 - x1) * u0 + (x0 - x2) * u1);
    const dvdy = sign * ((x1 - x0) * v2 + (x2 - x1) * v0 + (x0 - x2) * v1);

    if ((dudx < 0 && dudy === 0) || (dudy < 0 && dudx === 0)) gpu.quadU = 1;
    if ((dvdx < 0 && dvdy === 0) || (dvdy < 0 && dvdx === 0)) gpu.quadV = 1;
  }

  const renderTexture = (data, cb) => {
    const packetId = data[0] >>> 24;

    if ((packetId & 6) === 6) {
      data[0] |= 0x80000000;
      cb();

      nextPrimitive(true);
      data[0] &= ~0x02000000;
      cb();
    }
    else {
      cb();
    }
  }


  const commands = {
    // Monochrome 3 point polygon
    pckt20: data => {
      drawTriangle(data, 0, 1, 0, 2, 0, 3);
    },

    // Textured 3 point polygon
    pckt24: data => {
      gpu.updateTexturePage(data[4] >>> 16);

      renderTexture(data, () => {
        drawTriangle(data, 0, 1, 0, 3, 0, 5, gpu.tx, gpu.ty, 2, 4, 6, data[2] >>> 16);
      });
    },

    // Monochrome 4 point polygon
    pckt28: data => {
      drawTriangle(data, 0, 1, 0, 2, 0, 3);
      drawTriangle(data, 0, 2, 0, 3, 0, 4);
    },

    // Textured 4 point polygon
    pckt2C: data => {
      gpu.updateTexturePage(data[4] >>> 16);

      flippedQuad(data, 1, 3, 5, 2, 4, 6);
      renderTexture(data, () => {
        drawTriangle(data, 0, 1, 0, 3, 0, 5, gpu.tx, gpu.ty, 2, 4, 6, data[2] >>> 16);
        drawTriangle(data, 0, 3, 0, 5, 0, 7, gpu.tx, gpu.ty, 4, 6, 8, data[2] >>> 16);
      });
      gpu.quadU = gpu.quadV = 0;
    },

    // Gradated 3 point polygon
    pckt30: data => {
      drawTriangle(data, 0, 1, 2, 3, 4, 5);
    },

    // Gradated textured 3 point polygon
    pckt34: data => {
      gpu.updateTexturePage(data[5] >>> 16);

      renderTexture(data, () => {
        drawTriangle(data, 0, 1, 3, 4, 6, 7, gpu.tx, gpu.ty, 2, 5, 8, data[2] >>> 16);
      });
    },

    // Gradated 4 point polygon
    pckt38: data => {
      drawTriangle(data, 0, 1, 2, 3, 4, 5);
      drawTriangle(data, 2, 3, 4, 5, 6, 7);
    },

    // Gradated textured 4 point polygon
    pckt3C: data => {
      gpu.updateTexturePage(data[5] >>> 16);

      flippedQuad(data, 1, 4, 7, 2, 5, 8);
      renderTexture(data, () => {
        drawTriangle(data, 0, 1, 3, 4, 6, 7, gpu.tx, gpu.ty, 2, 5, 8, data[2] >>> 16);
        drawTriangle(data, 3, 4, 6, 7, 9, 10, gpu.tx, gpu.ty, 5, 8, 11, data[2] >>> 16);
      });
      gpu.quadU = gpu.quadV = 0;
    },

    // Monochrome line
    pckt40: data => {
      drawLine(data, 0, 1, 0, 2);
    },

    // Monochrome polyline
    pckt48: function (data, size) {
      for (var i = 2; i < size; i += 1) {
        drawLine(data, 0, i - 1, 0, i);
      }
    },

    // Gradated line
    pckt50: data => {
      drawLine(data, 0, 1, 2, 3);
    },

    // Gradated polyline
    pckt58: function (data, size) {
      for (var i = 3; i < size; i += 2) {
        drawLine(data, i - 3, i - 2, i - 1, i);
      }
    },

    // Rectangle
    pckt60: data => {
      drawRectangle([data[0], data[1], data[2]], 0, 0, 0 >>> 0);
    },

    // Sprite
    pckt64: data => {
      const tx = (data[2] >>> 0) & 255;
      const ty = (data[2] >>> 8) & 255;

      renderTexture(data, () => {
        drawRectangle([data[0], data[1], data[3]], tx, ty, data[2] >>> 16);
      });
    },

    // Dot
    pckt68: data => {
      drawRectangle([data[0], data[1], 0x00010001], 0, 0, 0 >>> 0);
    },

    // 1*1 sprite
    pckt6C: data => {
      const tx = (data[2] >>> 0) & 255;
      const ty = (data[2] >>> 8) & 255;

      renderTexture(data, () => {
        drawRectangle([data[0], data[1], 0x00010001], tx, ty, data[2] >>> 16);
      });
    },

    // 8*8 rectangle
    pckt70: data => {
      drawRectangle([data[0], data[1], 0x00080008], 0, 0, 0 >>> 0);
    },

    // 8*8 sprite
    pckt74: data => {
      const tx = (data[2] >>> 0) & 255;
      const ty = (data[2] >>> 8) & 255;

      renderTexture(data, () => {
        drawRectangle([data[0], data[1], 0x00080008], tx, ty, data[2] >>> 16);
      });
    },

    // 16*16 rectangle
    pckt78: data => {
      drawRectangle([data[0], data[1], 0x00100010], 0, 0, 0 >>> 0);
    },

    // 16*16 sprite
    pckt7C: data => {
      const tx = (data[2] >>> 0) & 255;
      const ty = (data[2] >>> 8) & 255;

      renderTexture(data, () => {
        drawRectangle([data[0], data[1], 0x00100010], tx, ty, data[2] >>> 16);
      });
    },


  };
  const handlers = Array.from({ length: 256 }, (_, op) => commands['pckt' + (op & 0xfc).toString(16).toUpperCase()]);
  const packet = new Int32Array(16);
  const signed11 = value => (value << 21) >> 21;
  const applied = new Uint32Array(7);
  function apply(word) {
    switch (word >>> 24) {
      case 0xe1:
        gpu.status = (gpu.status & ~0x7ff) | (word & 0x7ff);
        gpu.txflip = (word >>> 12) & 1;
        gpu.tyflip = (word >>> 13) & 1;
        break;
      case 0xe2:
        gpu.twin = ((word & 31) << 3) | (((word >>> 5) & 31) << 11) |
          (((word >>> 10) & 31) << 19) | (((word >>> 15) & 31) << 27);
        break;
      case 0xe3:
        renderer.setDrawAreaTL(word & 1023, (word >>> 10) & 511);
        break;
      case 0xe4: {
        const right = word & 1023;
        renderer.setDrawAreaBR(right === 511 ? area.w - 1 : right, (word >>> 10) & 511);
        break;
      }
      case 0xe5: {
        const x = signed11(word);
        renderer.setDrawAreaOF(x === 0 ? (area.w - 512) / 2 : x, signed11(word >>> 11));
        break;
      }
      case 0xe6:
        gpu.status = (gpu.status & ~0x1800) | ((word & 3) << 11);
        break;
    }
  }

  function clear(x, width) {
    flushVertexBuffer();
    flushDepth();
    clearRect(0, x, area.y, width, area.h);
  }

  function render(vram, y, headers, words, resetAt, filterTextures = sharpTextures) {
    if (gl.isContextLost()) return false;
    for (let batch = 0; batch < headers.length; batch += 10) {
      const end = headers[batch + 8] + headers[batch + 9];
      for (let i = headers[batch + 8]; i < end;) {
        i = packetEnd(words, i, end);
        if (i > end) return false;
      }
    }
    settings.textureFilter = filterTextures ? 2 : 0;
    latchFilters(renderer);
    gpu.status = 0;
    area = { x: 0, y, w: 684, h: 256 };
    gl.activeTexture(gl.TEXTURE0);
    gl_bindTexture(TEXTURE_2D, upload);
    gl_texSubImage2D(TEXTURE_2D, 0, 0, 0, 1024, 512, gl.RED_INTEGER, gl.UNSIGNED_SHORT, vram);
    renderer.seenRender = true;
    clear(0, area.w);
    applied.fill(0);
    for (let batch = 0; batch < headers.length; batch += 10) {
      if (batch / 10 === resetAt) clear((area.w - 512) / 2, 512);
      for (let k = 1; k < 7; ++k) {
        if (!batch || applied[k] !== headers[batch + k]) apply(applied[k] = headers[batch + k]);
      }
      const end = headers[batch + 8] + headers[batch + 9];
      for (let i = headers[batch + 8]; i < end; i = packetEnd(words, i, end)) {
        const word = words[i], op = word >>> 24;
        if (op >= 0x20 && op < 0x80) {
          const n = drawLengths[(op - 0x20) >> 2];
          if (!n) {
            const stride = (op & 16) ? 2 : 1;
            const terminator = packetEnd(words, i, end) - 1;
            for (let q = i + 1 + stride; q < terminator; q += stride) {
              packet[0] = (word & 0xff000000) | ((stride === 2 ? words[q - 3] : word) & 0xffffff);
              packet[1] = words[q - stride];
              packet[2] = words[q - (stride === 2 ? 1 : 0)];
              packet[3] = words[q];
              nextPrimitive();
              drawLine(packet, 0, 1, stride === 2 ? 2 : 0, stride === 2 ? 3 : 2);
            }
            continue;
          }
          for (let k = 0; k < n; ++k) packet[k] = words[i + k];
          nextPrimitive();
          if (n > 1) handlers[op]?.(packet);
        } else if (op === 2) {
          renderer.fillRectangle(words.subarray(i, i + 3));
        } else if (op >= 0xe1 && op <= 0xe6) {
          apply(applied[op & 7] = word);
        }
      }
    }
    renderer.onVBlankBegin();
    return true;
  }

  function redraw() {
    if (!area || gl.isContextLost()) return false;
    renderer.setTransparencyMode(4, renderer.programDisplay);
    showDisplay(renderer, 0, area);
    return true;
  }

  return { render, redraw };
}
