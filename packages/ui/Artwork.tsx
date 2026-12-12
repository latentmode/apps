import { useId } from "react"

// The nested squares of the Latent mark, with one colored corner per app.
export function LatentMark() {
  return (
    <svg className="appMark" viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <path d="M24 44H4V4H44V24" stroke="currentColor" strokeWidth="3.25" strokeLinejoin="round" />
      <path
        d="M24 44V24H44V34M24 44H34"
        stroke="currentColor"
        strokeWidth="3.25"
        strokeLinejoin="round"
        opacity=".55"
      />
      <rect x="33" y="33" width="12.5" height="12.5" rx="1.5" fill="var(--mark)" />
    </svg>
  )
}
const palettes = [
  ["#201d4b", "#8964a2", "#fbb799", "#42314f", "#272241"],
  ["#183347", "#467783", "#e8c58d", "#265059", "#122f39"],
  ["#432036", "#bc6364", "#ffcc87", "#8c454c", "#4d2736"],
  ["#212846", "#627da4", "#dbcdeb", "#414770", "#222946"],
  ["#153430", "#739689", "#f5dea3", "#35635b", "#193d3b"],
]
export function Scene({ index = 0 }: { index?: number }) {
  const id = useId(),
    p = palettes[Math.abs(index) % palettes.length] || palettes[0]
  const x = 62 + ((index * 47) % 130)
  return (
    <svg className="landscape" aria-hidden viewBox="0 0 260 124" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor={p[0]} />
          <stop offset=".58" stopColor={p[1]} />
          <stop offset="1" stopColor={p[2]} />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d="M0 0h260v124H0z" />
      {Array.from({ length: 52 }, (_, j) => (
        <circle
          key={j}
          cx={(j * j + 37 * j + index * 113) % 260}
          cy={(j ** 3 + 17 * j) % 73}
          r={j % 7 === 0 ? 0.85 : 0.39}
          fill="white"
          opacity={j % 3 === 0 ? 0.94 : 0.6}
        />
      ))}
      <circle cx={x} cy={57 + (index % 2) * 10} r={16 + (index % 3) * 5} fill="#fff1d7" />
      {[0, 1, 2].map((k) => (
        <path
          key={k}
          d={
            "M0 125" +
            Array.from(
              { length: 66 },
              (_, j) =>
                "L" +
                j * 4 +
                " " +
                (77 +
                  k * 14 +
                  14 * Math.sin(j * 0.13 + index * 3 + k * 37) +
                  Math.cos(j * 0.34 + index) * 5 +
                  3 * Math.sin(j * 2.5 + index + k)),
            ).join(" ") +
            "V125Z"
          }
          fill={k === 0 ? p[3] : p[4]}
          opacity={k === 0 ? 0.6 : k === 1 ? 0.7 : 1}
        />
      ))}
    </svg>
  )
}
