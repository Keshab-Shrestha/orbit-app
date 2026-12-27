import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const web = join(root, "web/public");
const icons = join(root, "desktop/src-tauri/icons");
const mark = readFileSync(join(web, "orbit-mark.svg"), "utf8");
const tray = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22">
  <mask id="gap">
    <rect width="22" height="22" fill="white"/>
    <circle cx="16.4" cy="5.6" r="3.9"/>
  </mask>
  <g mask="url(#gap)">
    <ellipse cx="11" cy="11" rx="8.4" ry="5.8" transform="rotate(-42 11 11)" fill="none" stroke="black" stroke-width="3.1"/>
  </g>
  <circle cx="16.4" cy="5.6" r="2.7"/>
</svg>`;

const { chromium } = createRequire(join(root, "web/package.json"))("playwright");
const browser = await chromium.launch();
const temp = mkdtempSync(join(tmpdir(), "orbit-icons-"));
const iconset = join(temp, "Orbit.iconset");
try {
  mkdirSync(iconset);
  mkdirSync(join(icons, "tray"), { recursive: true });
  const page = await browser.newPage();
  async function render(svg, size, dock = false) {
    const result = await page.evaluate(
      async ({ svg, size, dock }) => {
        const img = new Image();
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
        await img.decode();
        const canvas = document.createElement("canvas");
        const px = size * (size <= 128 ? 8 : 2);
        canvas.width = canvas.height = px;
        const ctx = canvas.getContext("2d");
        const pad = dock ? (Math.round(size * 0.09765625) * px) / size : 0;
        if (dock) {
          ctx.shadowColor = "rgba(0,0,0,.32)";
          ctx.shadowBlur = px * 0.03;
          ctx.shadowOffsetY = px * 0.019;
        }
        ctx.drawImage(img, pad, pad, px - pad * 2, px - pad * 2);
        const out = document.createElement("canvas");
        out.width = out.height = size;
        const target = out.getContext("2d");
        target.imageSmoothingQuality = "high";
        target.drawImage(canvas, 0, 0, size, size);
        return {
          png: out.toDataURL().split(",")[1],
          rgba: size === 44 ? Array.from(target.getImageData(0, 0, size, size).data) : [],
        };
      },
      { svg, size, dock },
    );
    return { png: Buffer.from(result.png, "base64"), rgba: Buffer.from(result.rgba) };
  }
  for (const size of [22, 44]) {
    const { png, rgba } = await render(tray, size);
    const file = join(icons, "tray", size === 22 ? "tray" : "tray@2x");
    writeFileSync(file + ".png", png);
    if (size === 44) writeFileSync(file + ".rgba", rgba);
  }
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const { png } = await render(mark, size * scale, true);
      const name = size + "x" + size + (scale === 2 ? "@2x" : "") + ".png";
      writeFileSync(join(iconset, "icon_" + name), png);
      if (size === 128 || (size === 32 && scale === 1)) writeFileSync(join(icons, name), png);
      if (size === 512 && scale === 1) writeFileSync(join(icons, "icon.png"), png);
    }
  }
  execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(icons, "icon.icns")]);
  for (const size of [64, 180, 192, 512]) {
    const name = size === 180 ? "apple-touch-icon.png" : "orbit-" + size + ".png";
    writeFileSync(join(web, name), (await render(mark, size)).png);
  }
  execFileSync("magick", [
    join(web, "orbit-64.png"),
    "-define",
    "icon:auto-resize=64,32,16",
    join(web, "favicon.ico"),
  ]);
} finally {
  rmSync(temp, { recursive: true, force: true });
  await browser.close();
}
