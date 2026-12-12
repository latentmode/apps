import { useEffect, useRef, useState } from "react"

const palettes = {
  morning: ["#f8bc8e", "#ffd69b", "#fff3cb", "#ce8c83", "#9a717b", "#665472", "#38354f"],
  afternoon: ["#8fa8f9", "#ffbf8c", "#ffe1a6", "#c48595", "#8966a0", "#534679", "#2b2a4c"],
  evening: ["#9572e4", "#fc8367", "#ffd394", "#c0647c", "#87477c", "#573667", "#2c233e"],
  night: ["#6175b2", "#a499e2", "#fff4db", "#6566a4", "#464981", "#2b345f", "#171e39"],
}

function timeOfDay(): keyof typeof palettes {
  const hour = new Date().getHours()
  if (hour < 5 || hour >= 21) return "night"
  if (hour < 12) return "morning"
  return hour < 17 ? "afternoon" : "evening"
}

// A small, static illustration. Seeded ridgelines stay put across visits and theme changes.
function drawHills(ctx: CanvasRenderingContext2D, time: keyof typeof palettes) {
  let seed = 48
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const [sky, horizon, sun, ...hills] = palettes[time]
  const night = time === "night"
  const x = 232,
    y = night ? 51 : time === "afternoon" ? 61 : 76
  ctx.setTransform(2, 0, 0, 2, 0, 0)
  ctx.clearRect(0, 0, 420, 140)

  const haze = ctx.createLinearGradient(0, 0, 0, 125)
  haze.addColorStop(0, sky + "00")
  haze.addColorStop(0.52, sky + "55")
  haze.addColorStop(0.84, horizon)
  ctx.fillStyle = haze
  ctx.fillRect(0, 0, 420, 140)
  const glow = ctx.createRadialGradient(x, y, 10, x, y, 84)
  glow.addColorStop(0, horizon + "b0")
  glow.addColorStop(1, horizon + "00")
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, 420, 140)
  ctx.save()
  ctx.fillStyle = sun
  ctx.beginPath()
  ctx.arc(x, y, night ? 13 : 19, 0, 2 * Math.PI)
  if (night) {
    ctx.clip()
    ctx.moveTo(x + 18, y - 4)
    ctx.arc(x + 6, y - 4, 12, 0, 2 * Math.PI)
  }
  ctx.fill("evenodd")
  ctx.restore()

  if (night) {
    ctx.fillStyle = "#fcf9ff"
    for (let i = 0; i < 105; i++) {
      const s = 0.45 + rand() * 1.1
      ctx.fillRect(rand() * 420, rand() * 90, s, s)
    }
  } else {
    ctx.fillStyle = "#fff0cc88"
    for (let i = 0; i < 28; i++) {
      ctx.beginPath()
      ctx.ellipse(
        60 + rand() * 320,
        35 + rand() * 64,
        5 + rand() * 26,
        0.24 + rand() * 0.62,
        0,
        0,
        2 * Math.PI,
      )
      ctx.fill()
    }
    ctx.strokeStyle = hills[3]
    ctx.lineWidth = 1.1
    for (const [bx, by, s] of [
      [153, 69, 4],
      [166, 61, 5],
      [181, 64, 3.5],
    ]) {
      ctx.beginPath()
      ctx.moveTo(bx - s, by - 1)
      ctx.quadraticCurveTo(bx - 1, by - 1, bx, by + 1.5)
      ctx.quadraticCurveTo(bx + 1, by - 2, bx + s, by - 3)
      ctx.stroke()
    }
  }

  seed = 56
  const ridges = [
    [114, 92, 78, 87, 95, 89, 96, 76, 51, 71, 99],
    [120, 98, 89, 77, 90, 105, 103, 93, 72, 85, 83],
    [122, 109, 101, 89, 98, 117, 114, 102, 89, 95, 112],
    [137, 132, 123, 115, 123, 135, 130, 118, 106, 113, 132],
  ]
  ridges.forEach((ridge, i) => {
    ctx.fillStyle = hills[i]
    ctx.beginPath()
    ctx.moveTo(0, 140)
    for (let px = 0; px < 420; px++) {
      const k = Math.floor(px / 42)
      const base = ridge[k] + (ridge[k + 1] - ridge[k]) * (px / 42 - k)
      const py = base + Math.sin(px / 7 + i) * 2 + Math.cos(px / 3) * 0.8 + rand() * 1.6
      ctx.lineTo(px, py)
      if (i >= 2 && rand() < 0.38) {
        const height = (i === 3 ? 14 : 5) * rand() + 1
        ctx.lineTo(px + 1, py - height)
        ctx.lineTo(px + 2, py)
      }
    }
    ctx.lineTo(420, 140)
    ctx.fill()
  })

  // A lookout lit by the last sunlight on the near ridge.
  ctx.save()
  ctx.translate(306, 81)
  ctx.fillStyle = ctx.strokeStyle = hills[3]
  ctx.lineWidth = 1.6
  ctx.stroke(new Path2D("M-6 6L-10 41M6 6L10 41M-8 33L7 17L-6 8M8 33L-7 17L6 8M3 0V-13"))
  ctx.fill(new Path2D("M-11 0L0 -7L11 0H8V6H12V8H-12V6H-8V0Z"))
  ctx.fillStyle = sun
  for (let i = -6; i <= 4; i += 5) ctx.fillRect(i, 1, 3.8, 3.6)
  ctx.restore()
  const fir = new Path2D(
    "M0 0L-2 9L-1 8L-4 15L-2 14L-5 21L-3 20L-6 26L-1 25V30H1V25L6 26L3 20L5 21L2 14L4 15L1 8L2 9Z",
  )
  for (const [px, py, size] of [
    [100, 90, 1.3],
    [118, 77, 1.65],
    [129, 98, 0.9],
    [152, 99, 1.1],
    [271, 102, 1],
    [327, 85, 1.15],
    [338, 78, 1.5],
  ]) {
    ctx.save()
    ctx.translate(px, py)
    ctx.scale(size * 0.72, size)
    ctx.fill(fir)
    ctx.restore()
  }
}

export function ChatGreeting() {
  const [time, setTime] = useState(timeOfDay)
  const scene = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const sync = () => setTime(timeOfDay())
    const interval = window.setInterval(sync, 60000)
    document.addEventListener("visibilitychange", sync)
    return () => {
      clearInterval(interval)
      document.removeEventListener("visibilitychange", sync)
    }
  }, [])
  useEffect(() => {
    const ctx = scene.current?.getContext("2d")
    if (ctx) drawHills(ctx, time)
  }, [time])
  return (
    <header className="chatGreeting">
      <canvas ref={scene} aria-hidden="true" width={840} height={280} />
      <h1>Good {time === "night" ? "evening" : time}</h1>
    </header>
  )
}
