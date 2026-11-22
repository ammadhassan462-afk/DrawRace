# ART BIBLE — Track Racer

> Visual direction derived from the UI concept mockups (`menu-race-your-track.png`, `menu-track-racer.png`, `flow-4-screens.png`). Mockups are concept art for mood, palette, and layout—not pixel-exact specs.

## 1. Visual Pillars
1. **Bright cartoon low-poly daytime:** crisp sunlit blue sky, vibrant meadow grass, stylized pine trees, flat mountain silhouettes, red/white curbs, and clean readable asphalt.
2. **Readable speed without post-processing:** road stripes, curbs, ground texture, and dynamic FOV convey speed cleanly—**no motion blur, no bloom, no WebGL post-processing**.
3. **Neon blueprint → sunny arcade 3D:** the Draw Track screen is a sleek deep-navy glowing blueprint sketchpad; hitting **Race!** bursts into a bright daytime arcade circuit.
4. **60 FPS mobile budget:** every visual choice stays under **30 draw calls** per frame, no real-time shadows, and DPR capped at `1.5`.

## 2. Color Palette (CSS Custom Properties)

Sampled from the mockups and adjusted after inspecting the PNGs (notably grass shifted from pale `#B8D858` to sunlit meadow green `#6CC03C`, and secondary Clear button tuned to cool slate-gray `#2D405E`):

```css
:root {
  /* UI — Blues & Neutrals */
  --blue-primary:   #0868F8; /* Race!, Settings, Race Again buttons, car body */
  --blue-bright:    #0888F8; /* Glossy top highlight on blue buttons */
  --blue-deep:      #0848A8; /* Bottom bevel, icon tiles, dark panels */
  --navy-bg:        #082858; /* Draw screen blueprint background */
  --navy-vignette:  #051B40; /* Draw screen outer edge depth */
  --grid-line:      #184898; /* Draw screen blueprint grid lines */
  --neon-core:      #B4FCFC; /* Neon stroke bright inner core */
  --neon-glow:      #045CFC; /* Neon stroke outer electric-blue glow */
  --btn-secondary:  #2D405E; /* Clear button dark slate-gray fill */
  --btn-sec-light:  #41587A; /* Clear button glossy top highlight */

  /* UI — Yellows & Accents */
  --yellow-cta:     #F8B808; /* Menu Play CTA, 1st Place ribbon, POS/LAP highlight */
  --yellow-light:   #F8C808; /* Glossy top highlight on yellow CTA & trophy */
  --yellow-deep:    #D89200; /* Bottom bevel on yellow CTA & ribbon folds */
  --white:          #FFFFFF;
  --text-dark:      #122038; /* High-contrast text on yellow/white buttons */

  /* World — Daytime 3D Palette */
  --sky-light:      #48A8F8; /* Horizon sky / fog tint */
  --sky-deep:       #0878F8; /* Zenith sky */
  --asphalt:        #686878; /* Road surface */
  --curb-red:       #E53935; /* Track edge curb stripe */
  --grass-lit:      #6CC03C; /* Sunlit meadow grass (corrected from #B8D858) */
  --grass-shade:    #4A9428; /* Subtle grass pattern / variation */
  --pine-foliage:   #2E7D32; /* Low-poly pine trees */
  --mountain-mist:  #6E9AD8; /* Flat distant mountain backdrop */
}
```

## 3. Screen-by-Screen Direction

### 3.1 Title Menu (`MENU`)
- Bold tilted arcade **Track Racer** logo with checkered flag accent and tagline *"Draw • Race • Win!"*.
- Glossy rounded pill buttons with subtle top specular sheen, bottom bevel, and crisp border:
  - Large golden-yellow **Play** CTA (`--yellow-cta` / `--yellow-light`) with play triangle icon.
  - Blue **Settings** (sound on/off) and **Help** buttons (`--blue-primary` / `--blue-bright`).
- Bright daytime track/car backdrop (3D or stylized background).

### 3.2 Draw Screen (`DRAW`)
- Fullscreen dark-blue blueprint grid (`--navy-bg` with subtle radial vignette to `--navy-vignette` and `--grid-line` grid).
- Subtle angled **checkered flag corner decorations** in all four corners.
- Clean bold white prompt at top: *"Draw a closed loop track"*.
- Glowing electric-blue neon stroke (`--neon-glow` outer halo + `--neon-core` / `#FFFFFF` inner core) with a bright glowing white start dot, auto-closing smoothly on release.
- Side-by-side rounded glossy pill buttons at bottom:
  - **Clear:** dark slate-gray (`--btn-secondary` / `--btn-sec-light`) with white trash icon.
  - **Race!:** glossy arcade blue (`--blue-primary` / `--blue-bright`) with white crossed checkered-flag icon (disabled/dimmed until valid).

### 3.3 Countdown & Race Scene (`COUNTDOWN`, `RACE`)
| Element | Direction |
|---|---|
| Sky & depth | Bright blue daytime sky (`--sky-light` to `--sky-deep`) + matching horizon fog; `HemisphereLight` + `DirectionalLight` (no shadows) |
| Road | Flat ribbon (`BufferGeometry`), medium slate asphalt (`--asphalt`), dashed white center line |
| Curbs | Crisp red (`--curb-red`) and white (`--white`) striped edges |
| Start/Finish | Black-and-white checkered road strip at `t = 0` + overhead checkered Start/Finish arch gate |
| Ground | Sunlit cartoon grass (`--grass-lit` / `--grass-shade`) with subtle tiling/grid variation so speed reads |
| Backdrop | Flat distant mountain silhouette backdrop (`--mountain-mist`) — zero heavy terrain geometry |
| Scenery (Phase 4) | Low-poly pine trees, tire stacks (red/white/black), and grandstand via `InstancedMesh` |
| Player car | Blue low-poly arcade sports car (`--blue-primary`) with twin white racing stripes; placeholder primitive in Phase 2, `.glb` in Phase 4 |
| Bot cars | 3–5 low-poly arcade cars in distinct vibrant colors (red, yellow, green, purple/navy) |
| Countdown | Chase view behind player car + bots under the start arch; bold centered vertical `3 → 2 → 1 → GO!` stack |

### 3.4 In-Race HUD
- Translucent dark-navy rounded pills (`rgba(12, 26, 52, 0.72)`) with bold sans-serif typography:
  - **Top-left:** `LAP 1/3` (yellow current lap numeral).
  - **Top-center:** 2D track mini-map (white track loop, blue player dot, colored bot dots).
  - **Top-right:** `POS 2/5` (yellow rank numeral) + camera toggle button (`>= 44px` touch target).
  - **Bottom-left:** two translucent circular arrow buttons (`<` and `>`) that highlight when steering left/right.
  - **Bottom-right:** circular arc speedometer gauge (blue neon arc fill) with `KM/H` readout.
- Respect device safe areas (`env(safe-area-inset-*)`).

### 3.5 Finish Screen (`FINISH`)
- Golden trophy with laurel wreath above a golden placement ribbon (`1st PLACE!`, `2nd PLACE!`, `3rd PLACE!`; cool blue/silver non-podium ribbon variant for 4th+).
- Total time row with stopwatch icon (`Total Time: MM:SS.cc`).
- Capped 2D canvas/DOM confetti burst for top-3 finishes only.
- Two glossy pill buttons: **Race Again** (glossy blue with restart icon) and **Draw New Track** (glossy white/light-blue with pencil icon).

## 4. Technical Art Constraints
- Models under 1,500 tris (scenery under 300), single material/texture each.
- Textures power-of-2: 512 for road/ground, 256 for small decals.
- **No real-time shadows** (`shadowMap.enabled = false`).
- **No post-processing or motion blur.**
- Draw calls **under 30 per frame**; locked **60 FPS** on mid-range Android.
