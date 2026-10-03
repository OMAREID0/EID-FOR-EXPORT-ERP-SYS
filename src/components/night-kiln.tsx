import { useEffect, useRef } from "react";

const ASH = Array.from({ length: 18 }, (_, i) => ({
  left: `${(i * 53) % 100}%`,
  top: `${(i * 37) % 100}%`,
  delay: `${(i % 9) * 1.4}s`,
  duration: `${22 + (i % 6) * 3}s`,
}));

/** Slow ember wash, a few ash specks, and a desktop pointer. Clicks pass through. */
export function NightKilnAtmosphere() {
  const dot = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const fine = window.matchMedia("(pointer: fine)").matches;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!fine || reduce) return;
    let x = 0;
    let y = 0;
    let rx = 0;
    let ry = 0;
    let frame = 0;
    const move = (e: PointerEvent | MouseEvent) => {
      x = e.clientX;
      y = e.clientY;
      const host = dot.current?.parentElement;
      if (host) host.style.visibility = "visible";
    };
    const over = (e: PointerEvent | MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const field = Boolean(target?.closest("input, textarea, select, option"));
      ring.current?.classList.toggle("is-hot", Boolean(target?.closest("a, button")));
      const host = dot.current?.parentElement;
      if (host) host.style.visibility = field ? "hidden" : "visible";
    };
    const leave = () => {
      const host = dot.current?.parentElement;
      if (host) host.style.visibility = "hidden";
    };
    const loop = () => {
      rx += (x - rx) * 0.18;
      ry += (y - ry) * 0.18;
      if (dot.current) dot.current.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      if (ring.current) ring.current.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
      frame = requestAnimationFrame(loop);
    };
    const opts = { capture: true, passive: true } as const;
    document.addEventListener("pointermove", move, opts);
    document.addEventListener("mousemove", move, opts);
    document.addEventListener("pointerover", over, opts);
    document.addEventListener("mouseover", over, opts);
    document.documentElement.addEventListener("pointerleave", leave);
    frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointermove", move, opts);
      document.removeEventListener("mousemove", move, opts);
      document.removeEventListener("pointerover", over, opts);
      document.removeEventListener("mouseover", over, opts);
      document.documentElement.removeEventListener("pointerleave", leave);
    };
  }, []);

  return (
    <>
      <div className="nk-atmosphere" aria-hidden="true">
        <div className="nk-glow" />
        {ASH.map((speck, i) => (
          <span key={i} className="nk-ash" style={speck} />
        ))}
      </div>
      <div className="nk-cursor" aria-hidden="true">
        <div ref={dot} className="nk-cursor-dot" />
        <div ref={ring} className="nk-cursor-ring" />
      </div>
    </>
  );
}
