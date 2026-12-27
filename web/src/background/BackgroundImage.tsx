import { useState } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { backgroundImageUrl, imageFilter, imageScale, scrimColor } from "./backgroundImageLogic";

/** The picture and its scrim, one layer at z -20 under the digit canvas (z -10). The scrim is drawn over the picture. */
export function BackgroundImageLayer({
  name,
  dim,
  blur,
}: {
  readonly name: string;
  readonly dim: number;
  readonly blur: number;
}) {
  const [state, setState] = useState<{ name: string; status: "loading" | "loaded" | "failed" }>({
    name,
    status: "loading",
  });
  // A new file starts again; a failed or loading file shows nothing (the scrim hides with it).
  const status = state.name === name ? state.status : "loading";
  if (status === "failed") return null;
  const shown = status === "loaded";
  return (
    <div
      aria-hidden="true"
      data-slot="background-image"
      className="pointer-events-none fixed inset-0 -z-20 overflow-hidden transition-opacity duration-[400ms] motion-reduce:transition-none"
      style={{ opacity: shown ? 1 : 0 }}
    >
      <img
        alt=""
        src={backgroundImageUrl(name)}
        decoding="async"
        draggable={false}
        onLoad={() => setState({ name, status: "loaded" })}
        onError={() => setState({ name, status: "failed" })}
        className="h-full w-full object-cover object-center"
        style={{
          filter: imageFilter(blur),
          transform: `scale(${imageScale(blur)})`,
        }}
      />
      <div
        data-slot="background-image-scrim"
        className="absolute inset-0"
        style={{ backgroundColor: scrimColor(dim) }}
      />
    </div>
  );
}

/** Fixed, click-through picture behind the whole app. Nothing is drawn when no picture is set. */
export function BackgroundImage() {
  const name = useClientSettings((settings) => settings.backgroundImage);
  const dim = useClientSettings((settings) => settings.backgroundImageDim);
  const blur = useClientSettings((settings) => settings.backgroundImageBlur);
  return name === null ? null : <BackgroundImageLayer name={name} dim={dim} blur={blur} />;
}
