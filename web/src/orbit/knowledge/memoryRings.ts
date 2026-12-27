// Paint on the existing non-interactive overlay, before the graph links.
export function drawMemoryRings(
  ctx: CanvasRenderingContext2D,
  radius: number,
  seconds: number,
  theta: number,
  phi: number,
  dark: boolean,
  inspecting: boolean,
) {
  const tau = 2 * Math.PI;
  const opacity = inspecting ? 0.38 : 1;
  const tilt = -0.26 + 0.09 * Math.sin(theta);
  const inclination = 0.32 + 0.1 * Math.sin(phi);

  function ring(
    major: number,
    minor: number,
    angle: number,
    phase: number,
    color: string,
    weight: number,
  ) {
    ctx.save();
    ctx.rotate(angle);
    const orbit = (start: number, end: number) => {
      ctx.beginPath();
      ctx.ellipse(0, 0, major, minor, 0, start, end);
      ctx.stroke();
    };
    // Hide the far arc behind the shell. Keep the near arc faint over notes.
    const fade = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * 1.1);
    fade.addColorStop(0, color + "00");
    fade.addColorStop(0.84, color + "00");
    fade.addColorStop(1, color);
    ctx.strokeStyle = fade;
    ctx.lineWidth = 1;
    ctx.globalAlpha = opacity * weight * 0.39;
    orbit(Math.PI, tau);
    const rim = ctx.createLinearGradient(-major, 0, major, 0);
    rim.addColorStop(0, color);
    rim.addColorStop(0.5, color + "40");
    rim.addColorStop(1, color);
    ctx.strokeStyle = rim;
    ctx.globalAlpha = opacity * weight * 0.68;
    orbit(0, Math.PI);

    const x = major * Math.cos(phase);
    const y = minor * Math.sin(phase);
    const depth = y >= 0 ? 1 : Math.max(0, Math.min(1, (Math.hypot(x, y) / radius - 0.96) * 8));
    if (depth > 0) {
      const tail = phase - 0.32;
      const trail = ctx.createLinearGradient(major * Math.cos(tail), minor * Math.sin(tail), x, y);
      trail.addColorStop(0, color + "00");
      trail.addColorStop(1, color);
      ctx.strokeStyle = trail;
      ctx.globalAlpha = opacity * weight * depth;
      ctx.lineWidth = 1.6;
      orbit(tail, phase);
      const glow = ctx.createRadialGradient(x, y, 0, x, y, 10);
      glow.addColorStop(0, dark ? "#ffffff" : color);
      glow.addColorStop(0.18, color);
      glow.addColorStop(1, color + "00");
      ctx.fillStyle = glow;
      ctx.fillRect(x - 10, y - 10, 20, 20);
    }
    ctx.restore();
  }

  ring(
    radius * 1.36,
    radius * inclination,
    tilt,
    seconds * 0.23 + 0.46,
    dark ? "#80edff" : "#00778e",
    1,
  );
  ring(
    radius * 1.51,
    radius * (inclination + 0.08),
    tilt + 0.11,
    seconds * 0.15 + 2.88,
    dark ? "#c6a1ff" : "#7541ac",
    0.74,
  );
}
