// Worldloom 织界 — brand ident "WEAVE / 2026"
// Standard MotionHarness scene. Deterministic + seekable, 1600x900 @ 30fps, 5.0s seamless loop.
//
// Beat sheet
//   0.00-0.88  paper ground: warp threads drop in, weft threads sweep, yellow shuttle lays the footer rule
//   0.58-0.88  cut-corner shutter closes (4 ink blades with acid-yellow inner edges)
//   0.93-1.42  shutter opens: mark tile in, ink slab / yellow slab arrive, divider-free stacked lockup
//   1.36-2.62  WORLDLOOM letters push in (staggered), 织界 strip grows, 2026, rules, footer
//   2.62-4.14  hold (poster frame at t=3.50)
//   4.16-4.90  stage lifts out, threads retract, shuttle line rewinds -> exact t=0 state at 5.0

const INK = '#161616'
const INK2 = '#5e5c54'
const PAPER = '#f1efe7'
const SIGNAL = '#ecff3a'
const DUR = 5

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)
const lerp = (a, b, p) => a + (b - a) * p
const snap = (x) => 1 - Math.pow(1 - x, 5) // cubic-bezier(0.16, 1, 0.3, 1) family
const out3 = (x) => 1 - Math.pow(1 - x, 3)
const mech = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2) // cubic-bezier(0.7, 0, 0.2, 1)
const smooth = (x) => x * x * (3 - 2 * x)

const WARP_N = 39 // x = 40..1560 step 40
const WEFT_N = 21 // y = 40..840 step 40
const TITLE_W = 1456 // x 72..1528
const CAP_TOP = 330 // desired cap-top y of the wordmark

export default function ({ root }) {
  const sairaHref = new URL('../assets/fonts/Saira.ttf', import.meta.url).href
  const contoursHref = new URL('../assets/contours.svg', import.meta.url).href

  const style = document.createElement('style')
  style.textContent = `
  @font-face{font-family:"Saira WL";src:url("${sairaHref}") format("truetype");font-weight:100 900;font-stretch:50% 125%;font-display:block;}
  #wlw{position:absolute;inset:0;overflow:hidden;background:${PAPER};font-family:"Saira WL","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;}
  #wlw *{box-sizing:border-box;}
  #wlw .abs{position:absolute;}
  #wlw .warp{position:absolute;top:0;width:1.5px;height:900px;background:${INK};transform-origin:center top;will-change:transform;}
  #wlw .warp.acc{width:3px;margin-left:-0.75px;background:${SIGNAL};}
  #wlw .weft{position:absolute;left:0;height:1.5px;width:1600px;background:${INK};transform-origin:left center;will-change:transform;}
  #wlw #rule{left:72px;top:812px;width:1456px;height:2px;background:${INK};opacity:.42;transform-origin:left center;}
  #wlw #shuttle{left:0;top:800px;width:132px;height:26px;will-change:transform;opacity:0;}
  #wlw .sh-body{position:relative;width:132px;height:26px;background:${SIGNAL};border:2px solid ${INK};clip-path:polygon(0 50%,30px 0,102px 0,132px 50%,102px 100%,30px 100%);}
  #wlw .sh-band{position:absolute;left:46px;top:6px;width:40px;height:14px;background:${INK};clip-path:polygon(0 0,100% 0,100% 100%,6px 100%,0 8px);}
  #wlw .sh-notch{position:absolute;left:84px;top:9px;width:14px;height:8px;background:${PAPER};}
  #wlw .blade{position:absolute;background:${INK};will-change:transform;}
  #wlw .blade .edge{position:absolute;background:${SIGNAL};}
  #wlw #bTop{left:0;top:0;width:1600px;height:470px;clip-path:polygon(0 0,1600px 0,1600px 400px,1530px 470px,0 470px);}
  #wlw #bTop .edge{left:0;bottom:0;width:1600px;height:8px;}
  #wlw #bBottom{left:0;top:430px;width:1600px;height:470px;clip-path:polygon(0 0,1530px 0,1600px 70px,1600px 470px,0 470px);}
  #wlw #bBottom .edge{left:0;top:0;width:1600px;height:8px;}
  #wlw #bLeft{left:0;top:0;width:820px;height:900px;clip-path:polygon(0 0,820px 0,820px 830px,740px 900px,0 900px);}
  #wlw #bLeft .edge{right:0;top:0;width:8px;height:900px;}
  #wlw #bRight{left:780px;top:0;width:820px;height:900px;clip-path:polygon(0 0,820px 0,820px 900px,80px 900px,0 820px);}
  #wlw #bRight .edge{left:0;top:0;width:8px;height:900px;}
  #wlw #title{left:72px;white-space:nowrap;font-size:150px;font-weight:800;line-height:1;letter-spacing:.004em;color:${INK};font-stretch:125%;font-variation-settings:"wdth" 125;transform-origin:left center;will-change:transform;}
  #wlw #title .ltr{display:inline-block;will-change:transform,opacity;}
  #wlw #zhWrap{left:72px;top:514px;display:inline-block;}
  #wlw #zhBg{position:absolute;inset:0;background:${SIGNAL};clip-path:polygon(0 0,100% 0,100% calc(100% - 20px),calc(100% - 20px) 100%,0 100%);transform-origin:left center;}
  #wlw #zh{position:relative;font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;font-weight:700;font-size:54px;line-height:1;letter-spacing:.2em;color:${INK};padding:17px 30px 17px 24px;white-space:nowrap;}
  #wlw #eyebrow{left:72px;top:58px;display:flex;align-items:center;gap:12px;font-size:14px;font-weight:700;letter-spacing:.3em;color:${INK};line-height:1;white-space:nowrap;}
  #wlw #eyebrow .tick{width:14px;height:14px;background:${SIGNAL};clip-path:polygon(0 0,100% 0,100% 58%,58% 100%,0 100%);}
  #wlw #slab{left:1348px;top:112px;width:180px;height:76px;background:${SIGNAL};clip-path:polygon(0 0,100% 0,100% 50px,130px 76px,0 76px);}
  #wlw #slabSq{left:70px;top:18px;width:40px;height:40px;background:${INK};clip-path:polygon(0 0,100% 0,100% 30px,30px 40px,0 40px);}
  #wlw #markWrap{left:72px;top:132px;width:116px;height:116px;}
  #wlw #year{left:212px;top:146px;font-size:82px;font-weight:800;letter-spacing:.02em;line-height:1;color:${INK};font-variation-settings:"wdth" 112;white-space:nowrap;}
  #wlw #yearRule{left:214px;top:238px;width:320px;height:2px;background:${INK};opacity:.45;transform-origin:left center;}
  #wlw #yearTick{left:540px;top:234px;width:34px;height:10px;background:${SIGNAL};}
  #wlw #underRule{left:250px;top:554px;width:180px;height:8px;background:${SIGNAL};clip-path:polygon(0 0,100% 0,100% calc(100% - 8px),calc(100% - 8px) 100%,0 100%);transform-origin:left center;}
  #wlw #underHair{left:446px;top:557px;width:1082px;height:2px;background:${INK};opacity:.38;transform-origin:left center;}
  #wlw #blkA{left:72px;top:742px;width:44px;height:44px;background:${INK};clip-path:polygon(0 0,100% 0,100% 32px,32px 44px,0 44px);}
  #wlw #blkB{left:124px;top:742px;width:44px;height:44px;background:${SIGNAL};clip-path:polygon(0 0,100% 0,100% 32px,32px 44px,0 44px);}
  #wlw #blkRule{left:180px;top:762px;width:220px;height:2px;background:${INK};opacity:.42;transform-origin:left center;}
  #wlw #footL{left:72px;top:832px;font-size:15px;font-weight:600;letter-spacing:.22em;color:${INK2};line-height:1;white-space:nowrap;}
  #wlw #footR{right:72px;top:832px;font-size:15px;font-weight:600;letter-spacing:.22em;color:${INK2};line-height:1;white-space:nowrap;}
  #wlw #tickTR{right:72px;top:58px;width:14px;height:14px;background:${INK};clip-path:polygon(0 0,100% 0,100% 100%,4px 100%,0 10px);}
  #wlw #tickBL{left:72px;top:818px;width:0px;height:0px;}
  `

  const lettersHtml = 'WORLDLOOM'.split('').map((c) => `<span class="ltr">${c}</span>`).join('')

  const wrap = document.createElement('div')
  wrap.id = 'wlw'
  wrap.innerHTML = `
    <img id="contours" class="abs" alt="" src="${contoursHref}" style="left:-6px;top:-6px;width:1612px;height:912px;opacity:.9;will-change:transform" />
    <div id="weave" class="abs" style="inset:0"></div>
    <div id="rule" class="abs"></div>
    <div id="shuttle" class="abs"><div class="sh-body"><div class="sh-band"></div><div class="sh-notch"></div></div></div>
    <div id="stage" class="abs" style="inset:0">
      <div id="eyebrow" class="abs"><span class="tick"></span>WORLDLOOM</div>
      <div id="slab" class="abs"><div id="slabSq" class="abs"></div></div>
      <div id="markWrap" class="abs">
        <svg viewBox="0 0 256 256" width="116" height="116" style="display:block">
          <path d="M0 0H256V208L208 256H0Z" fill="${INK}"/>
          <path id="mkRing" d="M128 42 A84 84 0 1 1 128 210 A84 84 0 1 1 128 42" fill="none" stroke="${SIGNAL}" stroke-width="17" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/>
          <path id="mkStem" d="M128 112 V42" fill="none" stroke="${SIGNAL}" stroke-width="17" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/>
          <path id="mkW" d="M68 64 L99 178 L128 112 L157 178 L188 64" fill="none" stroke="${SIGNAL}" stroke-width="22" stroke-linejoin="miter" stroke-linecap="butt" pathLength="1" stroke-dasharray="1" stroke-dashoffset="1"/>
        </svg>
      </div>
      <div id="year" class="abs">2026</div>
      <div id="yearRule" class="abs"></div>
      <div id="yearTick" class="abs"></div>
      <div id="title" class="abs">${lettersHtml}</div>
      <div id="zhWrap" class="abs"><div id="zhBg" class="abs"></div><div id="zh">织界</div></div>
      <div id="underRule" class="abs"></div>
      <div id="underHair" class="abs"></div>
      <div id="blkA" class="abs"></div>
      <div id="blkB" class="abs"></div>
      <div id="blkRule" class="abs"></div>
      <div id="footL" class="abs">WORLDLOOM / 织界</div>
      <div id="footR" class="abs">V0.2.0</div>
      <div id="tickTR" class="abs"></div>
    </div>
    <div id="shutter" class="abs" style="inset:0">
      <div class="blade" id="bLeft"><div class="edge"></div></div>
      <div class="blade" id="bRight"><div class="edge"></div></div>
      <div class="blade" id="bBottom"><div class="edge"></div></div>
      <div class="blade" id="bTop"><div class="edge"></div></div>
    </div>
  `
  root.append(style, wrap)

  const $ = (id) => wrap.querySelector('#' + id)
  const contours = $('contours')
  const rule = $('rule')
  const shuttle = $('shuttle')
  const stage = $('stage')
  const eyebrow = $('eyebrow')
  const slab = $('slab')
  const slabSq = $('slabSq')
  const markWrap = $('markWrap')
  const mkRing = $('mkRing')
  const mkStem = $('mkStem')
  const mkW = $('mkW')
  const year = $('year')
  const yearRule = $('yearRule')
  const yearTick = $('yearTick')
  const title = $('title')
  const letters = Array.from(title.querySelectorAll('.ltr'))
  const zhWrap = $('zhWrap')
  const zhBg = $('zhBg')
  const zh = $('zh')
  const underRule = $('underRule')
  const underHair = $('underHair')
  const blkA = $('blkA')
  const blkB = $('blkB')
  const blkRule = $('blkRule')
  const footL = $('footL')
  const footR = $('footR')
  const tickTR = $('tickTR')
  const bTop = $('bTop')
  const bBottom = $('bBottom')
  const bLeft = $('bLeft')
  const bRight = $('bRight')

  // ---- weave threads (created once) ----
  const weave = $('weave')
  const warps = []
  for (let k = 0; k < WARP_N; k++) {
    const el = document.createElement('div')
    const accent = k === 9 || k === 29
    // keep the two accent (acid-yellow) warp threads off the wordmark's first letters: 9/29 are fine by design
    el.className = 'warp' + (accent ? ' acc' : '')
    el.style.left = 40 + k * 40 + 'px'
    weave.append(el)
    warps.push({ el, accent })
  }
  const wefts = []
  for (let r = 0; r < WEFT_N; r++) {
    const el = document.createElement('div')
    el.className = 'weft'
    el.style.top = 40 + r * 40 + 'px'
    weave.append(el)
    wefts.push(el)
  }

  // ---- shutter blade openness ----
  const CLOSE = { left: 0.62, right: 0.64, bottom: 0.58, top: 0.60 }
  const OPEN = { left: 0.98, right: 1.0, bottom: 0.93, top: 0.96 }
  const C_DUR = 0.24
  const O_DUR = 0.42
  function bladeOpen(t, key) {
    if (t < CLOSE[key]) return 1
    if (t < OPEN[key]) return 1 - mech(clamp01((t - CLOSE[key]) / C_DUR))
    return mech(clamp01((t - OPEN[key]) / O_DUR))
  }

  let fit = null

  function prepareFrame(time) {
    const t = ((time % DUR) + DUR) % DUR

    // ---- one-off fit of the wordmark (font metrics are final: harness waits for fonts) ----
    if (fit == null) {
      title.style.transform = 'none'
      for (const l of letters) l.style.transform = 'none'
      title.style.fontSize = '150px'
      let fs = 150
      for (let pass = 0; pass < 3; pass++) {
        const nat = title.getBoundingClientRect().width || 1
        fs = Math.min(280, fs * (TITLE_W / nat))
        title.style.fontSize = fs.toFixed(3) + 'px'
      }
      title.style.top = (CAP_TOP - 0.16 * fs).toFixed(2) + 'px'
      fit = { fs }
    }

    // ---- contours: slow 5s elliptical drift (returns to start => seamless) ----
    {
      const a = (t / DUR) * Math.PI * 2
      contours.style.transform = `translate(${(Math.cos(a) * 3).toFixed(2)}px, ${(Math.sin(a) * 7).toFixed(2)}px)`
    }

    // ---- ground weave ----
    {
      const dim = smooth(clamp01((t - 0.8) / 0.22))
      const weaveOp = lerp(0.15, 0.052, dim)
      const accFade = 1 - smooth(clamp01((t - 0.78) / 0.2))
      for (let k = 0; k < warps.length; k++) {
        const w = warps[k]
        const pin = out3(clamp01((t - (0.08 + k * 0.01)) / 0.26))
        const pout = mech(clamp01((t - (4.4 + k * 0.006)) / 0.22))
        const s = pin * (1 - pout)
        w.el.style.transform = `scaleY(${s.toFixed(4)})`
        w.el.style.opacity = (w.accent ? pin * accFade : weaveOp).toFixed(3)
      }
      for (let r = 0; r < wefts.length; r++) {
        const pin = out3(clamp01((t - (0.16 + r * 0.008)) / 0.26))
        const pout = mech(clamp01((t - (4.44 + r * 0.008)) / 0.22))
        const s = pin * (1 - pout)
        wefts[r].style.transform = `scaleX(${s.toFixed(4)})`
        wefts[r].style.opacity = weaveOp.toFixed(3)
      }

      // shuttle lays the footer hairline (weft), then rewinds at the end
      const sp = clamp01((t - 0.3) / 0.56)
      const sx = lerp(-170, 1650, mech(sp))
      const invisible = sp <= 0 || sp >= 1
      shuttle.style.opacity = invisible ? '0' : '1'
      shuttle.style.transform = `translate(${sx.toFixed(1)}px, 0px)`
      const ruleIn = sp <= 0 ? 0 : sp >= 1 ? 1 : clamp01((sx + 132 - 72) / 1456)
      const ruleOut = mech(clamp01((t - 4.42) / 0.28))
      rule.style.transform = `scaleX(${(ruleIn * (1 - ruleOut)).toFixed(4)})`
    }

    // ---- shutter ----
    {
      const oT = bladeOpen(t, 'top')
      const oB = bladeOpen(t, 'bottom')
      const oL = bladeOpen(t, 'left')
      const oR = bladeOpen(t, 'right')
      bTop.style.transform = `translateY(${(-470 * oT).toFixed(2)}px)`
      bBottom.style.transform = `translateY(${(470 * oB).toFixed(2)}px)`
      bLeft.style.transform = `translateX(${(-820 * oL).toFixed(2)}px)`
      bRight.style.transform = `translateX(${(820 * oR).toFixed(2)}px)`
    }

    // ---- stage exit (whole lockup lifts + fades) ----
    {
      const ex = snap(clamp01((t - 4.16) / 0.34))
      stage.style.transform = `translateY(${(-22 * ex).toFixed(2)}px)`
      stage.style.opacity = (1 - smooth(clamp01((t - 4.16) / 0.3))).toFixed(3)
    }

    // ---- eyebrow ----
    {
      const p = snap(clamp01((t - 2.16) / 0.34))
      eyebrow.style.opacity = p > 0 ? '1' : '0'
      eyebrow.style.transform = `translateY(${(-12 * (1 - p)).toFixed(2)}px)`
    }

    // ---- top-right acid-yellow slab ----
    {
      const p = snap(clamp01((t - 1.22) / 0.42))
      slab.style.opacity = p > 0 ? '1' : '0'
      slab.style.transform = `translateX(${(90 * (1 - p)).toFixed(2)}px)`
      const q = snap(clamp01((t - 1.48) / 0.3))
      slabSq.style.opacity = q > 0 ? '1' : '0'
      slabSq.style.transform = `scale(${lerp(0.4, 1, q).toFixed(3)})`
    }

    // ---- mark tile + drawn symbol ----
    {
      const p = snap(clamp01((t - 1.14) / 0.4))
      markWrap.style.opacity = p > 0 ? '1' : '0'
      markWrap.style.transform = `translateX(${(-70 * (1 - p)).toFixed(2)}px)`
      const ring = out3(clamp01((t - 1.26) / 0.46))
      const stem = out3(clamp01((t - 1.62) / 0.2))
      const wpat = snap(clamp01((t - 1.66) / 0.44))
      mkRing.style.strokeDashoffset = (1 - ring).toFixed(4)
      mkStem.style.strokeDashoffset = (1 - stem).toFixed(4)
      mkW.style.strokeDashoffset = (1 - wpat).toFixed(4)
    }

    // ---- year 2026 ----
    {
      const p = snap(clamp01((t - 2.2) / 0.42))
      year.style.opacity = p > 0 ? '1' : '0'
      year.style.transform = `translateY(${(30 * (1 - p)).toFixed(2)}px)`
      yearRule.style.transform = `scaleX(${snap(clamp01((t - 2.42) / 0.36)).toFixed(4)})`
      const q = snap(clamp01((t - 2.56) / 0.28))
      yearTick.style.opacity = q > 0 ? '1' : '0'
      yearTick.style.transform = `scaleX(${q.toFixed(4)})`
      yearTick.style.transformOrigin = 'left center'
    }

    // ---- WORLDLOOM push-in ----
    {
      const push = snap(clamp01((t - 1.34) / 0.72))
      title.style.opacity = push > 0 ? '1' : '0'
      const sc = lerp(1.03, 1, push)
      title.style.transform = `translateX(${lerp(70, 0, push).toFixed(2)}px) scale(${sc.toFixed(4)})`
      for (let i = 0; i < letters.length; i++) {
        const p = snap(clamp01((t - (1.36 + i * 0.045)) / 0.42))
        letters[i].style.opacity = p > 0 ? '1' : '0'
        letters[i].style.transform = `translateX(${(54 * (1 - p)).toFixed(2)}px)`
      }
    }

    // ---- 织界 strip ----
    {
      const p = snap(clamp01((t - 2.04) / 0.34))
      zhBg.style.transform = `scaleX(${p.toFixed(4)})`
      const q = snap(clamp01((t - 2.14) / 0.36))
      zh.style.opacity = q > 0 ? '1' : '0'
      zh.style.transform = `translateX(${(-20 * (1 - q)).toFixed(2)}px)`
      underRule.style.transform = `scaleX(${snap(clamp01((t - 2.24) / 0.38)).toFixed(4)})`
      underHair.style.transform = `scaleX(${snap(clamp01((t - 2.4) / 0.42)).toFixed(4)})`
    }

    // ---- bottom-left cut blocks ----
    {
      const p = snap(clamp01((t - 2.3) / 0.38))
      blkA.style.opacity = p > 0 ? '1' : '0'
      blkA.style.transform = `translateY(${(26 * (1 - p)).toFixed(2)}px)`
      const q = snap(clamp01((t - 2.36) / 0.38))
      blkB.style.opacity = q > 0 ? '1' : '0'
      blkB.style.transform = `translateY(${(26 * (1 - q)).toFixed(2)}px)`
      blkRule.style.transform = `scaleX(${snap(clamp01((t - 2.46) / 0.4)).toFixed(4)})`
    }

    // ---- footer text + corner tick ----
    {
      const p = snap(clamp01((t - 2.36) / 0.34))
      footL.style.opacity = p > 0 ? '1' : '0'
      footL.style.transform = `translateY(${(8 * (1 - p)).toFixed(2)}px)`
      const q = snap(clamp01((t - 2.42) / 0.34))
      footR.style.opacity = q > 0 ? '1' : '0'
      footR.style.transform = `translateY(${(8 * (1 - q)).toFixed(2)}px)`
      const r = snap(clamp01((t - 2.5) / 0.3))
      tickTR.style.opacity = r > 0 ? '1' : '0'
      tickTR.style.transform = `scale(${lerp(0.4, 1, r).toFixed(3)})`
    }
  }

  return {
    prepareFrame,
    dispose() {
      style.remove()
      wrap.remove()
    },
  }
}
