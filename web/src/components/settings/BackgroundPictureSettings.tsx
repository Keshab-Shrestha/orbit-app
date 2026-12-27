import type { CSSProperties } from "react";
import { useCallback, useRef, useState } from "react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_BACKGROUND_IMAGE_BLUR,
  MAX_BACKGROUND_IMAGE_DIM,
  MIN_BACKGROUND_IMAGE_BLUR,
  MIN_BACKGROUND_IMAGE_DIM,
  type ClientSettings,
} from "@orbit/contracts/settings";

import { clampBlur, clampDim } from "../../background/backgroundImageLogic";
import { downscalePicture } from "../../background/downscalePicture";
import { isAllowedPicture, safeSuggestedName } from "../../background/pictureFile";
import { backgroundImageUrl, useOrbitApi, useOrbitQuery, type BackgroundFile, type OrbitApi } from "../../orbit/api";
import { ConfirmButton } from "../../orbit/knowledge/controls";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

export const BACKGROUND_PICTURE_EMPTY_TEXT = "Add a picture with the button, or drop one here. JPG, PNG or WebP, up to 12 MB.";
export const NOT_A_PICTURE_TEXT = "That file is not a picture. Use a JPG, PNG or WebP file.";
export const TOO_BIG_TEXT = "The picture is bigger than 12 MB, even after it was made smaller. Use a smaller one.";
const MAX_BYTES = 12_582_912;
const ADD_ACCEPT = "image/jpeg,image/png,image/webp";
const NONE = "__none__";

type PictureValues = Pick<ClientSettings, "backgroundImage" | "backgroundImageDim" | "backgroundImageBlur">;
export type BackgroundFilesState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly items: ReadonlyArray<BackgroundFile> };

const sliderStyle = (value: number, min: number, max: number): CSSProperties => {
  const ratio = (value - min) / (max - min);
  return {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  } as CSSProperties;
};

const OUTPUT_CLASS =
  "min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground";

function Slider(props: {
  readonly label: string;
  readonly id: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly unit: string;
  readonly onValue: (value: number) => void;
}) {
  return (
    <div className="flex w-full items-center gap-3 sm:w-52">
      <output className={OUTPUT_CLASS} htmlFor={props.id}>
        {props.value}
        {props.unit}
      </output>
      <input
        aria-label={props.label}
        className="settings-slider min-w-0 flex-1"
        id={props.id}
        max={props.max}
        min={props.min}
        onChange={(event) => props.onValue(Number(event.currentTarget.value))}
        step={1}
        style={sliderStyle(props.value, props.min, props.max)}
        type="range"
        value={props.value}
      />
    </div>
  );
}

/** The pure view: the owner's values, the file list state and a patch callback. */
export function BackgroundPictureView(props: {
  readonly values: PictureValues;
  readonly files: BackgroundFilesState;
  readonly update: (patch: Partial<PictureValues>) => void;
  /** Add and remove. Without it the view shows no controls for them. */
  readonly manage?: {
    readonly busy: boolean;
    readonly error: string | null;
    readonly onFile: (file: File) => void;
    readonly onRemove: () => void;
  };
}) {
  const { values, files, update, manage } = props;
  const [isDragging, setIsDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const isBusy = manage?.busy === true;
  const names = files.status === "ready" ? files.items.map((item) => item.name) : [];
  // A chosen file that left the folder stays listed, so the select can show it.
  const options =
    values.backgroundImage !== null && !names.includes(values.backgroundImage)
      ? [values.backgroundImage, ...names]
      : names;
  const isChanged =
    values.backgroundImage !== DEFAULT_UNIFIED_SETTINGS.backgroundImage ||
    values.backgroundImageDim !== DEFAULT_UNIFIED_SETTINGS.backgroundImageDim ||
    values.backgroundImageBlur !== DEFAULT_UNIFIED_SETTINGS.backgroundImageBlur;
  const reset = isChanged ? (
    <SettingResetButton
      label="background picture"
      onClick={() =>
        update({
          backgroundImage: DEFAULT_UNIFIED_SETTINGS.backgroundImage,
          backgroundImageDim: DEFAULT_UNIFIED_SETTINGS.backgroundImageDim,
          backgroundImageBlur: DEFAULT_UNIFIED_SETTINGS.backgroundImageBlur,
        })
      }
    />
  ) : null;
  const status =
    files.status === "loading"
      ? "Loading pictures..."
      : files.status === "error"
        ? `Could not load the pictures: ${files.message}`
        : files.items.length === 0
          ? BACKGROUND_PICTURE_EMPTY_TEXT
          : null;
  const takeFile = (file: File | undefined) => {
    if (file !== undefined) manage?.onFile(file);
  };
  return (
    <div
      aria-label="Drop a picture here to add it"
      role="group"
      className={isDragging ? "rounded-lg outline-2 outline-dashed outline-primary" : undefined}
      onDragOver={(event) => {
        if (manage === undefined || isBusy) return;
        event.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setIsDragging(false);
        if (!isBusy) takeFile(event.dataTransfer.files[0]);
      }}
    >
      <SettingsRow
        {...searchableSetting("background-picture")}
        description={status ?? "A picture behind the whole app. The surfaces stay translucent over it."}
        resetAction={reset}
        control={
          <div className="flex w-full items-center gap-3 sm:w-64">
            {values.backgroundImage !== null ? (
              <img
                alt=""
                className="h-9 w-14 shrink-0 rounded-md border border-border object-cover"
                decoding="async"
                src={backgroundImageUrl(values.backgroundImage)}
              />
            ) : null}
            <Select
              value={values.backgroundImage ?? NONE}
              onValueChange={(value) => {
                if (typeof value === "string") update({ backgroundImage: value === NONE ? null : value });
              }}
            >
              <SelectTrigger size="sm" className="w-full min-w-0" aria-label="Background picture">
                <SelectValue>{values.backgroundImage ?? "None"}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value={NONE}>None</SelectItem>
                {options.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        }
      />
      {manage !== undefined ? (
        <SettingsRow
          title="Add a picture"
          description={manage.error ?? "Choose a file, or drop it on this section."}
          control={
            <div className="flex items-center gap-2">
              <input
                ref={fileInput}
                accept={ADD_ACCEPT}
                className="hidden"
                data-testid="background-picture-file"
                type="file"
                onChange={(event) => {
                  takeFile(event.currentTarget.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
              <Button size="orbit" variant="outline" disabled={isBusy} onClick={() => fileInput.current?.click()}>
                {isBusy ? "Adding…" : "Add picture"}
              </Button>
              {values.backgroundImage !== null ? (
                <ConfirmButton label="Remove" confirmLabel="Remove picture" disabled={isBusy} onConfirm={manage.onRemove} />
              ) : null}
            </div>
          }
        />
      ) : null}
      {values.backgroundImage !== null ? (
        <>
          <SettingsRow
            title={`Dim, ${values.backgroundImageDim}%`}
            description="How much of the theme colour covers the picture. More dim keeps text easy to read."
            control={
              <Slider
                label="Background picture dim"
                id="background-image-dim"
                value={values.backgroundImageDim}
                min={MIN_BACKGROUND_IMAGE_DIM}
                max={MAX_BACKGROUND_IMAGE_DIM}
                unit="%"
                onValue={(value) => update({ backgroundImageDim: clampDim(value) })}
              />
            }
          />
          <SettingsRow
            title={`Blur, ${values.backgroundImageBlur} px`}
            description="Softens the picture only. Text is not blurred."
            control={
              <Slider
                label="Background picture blur"
                id="background-image-blur"
                value={values.backgroundImageBlur}
                min={MIN_BACKGROUND_IMAGE_BLUR}
                max={MAX_BACKGROUND_IMAGE_BLUR}
                unit="px"
                onValue={(value) => update({ backgroundImageBlur: clampBlur(value) })}
              />
            }
          />
        </>
      ) : null}
    </div>
  );
}

/** The "Background picture" rows of the Appearance panel. Changes apply at once. */
export function BackgroundPictureSettings(props: {
  readonly values: PictureValues;
  readonly update: (patch: Partial<PictureValues>) => void;
}) {
  const load = useCallback((api: OrbitApi) => api.backgrounds.list(), []);
  const query = useOrbitQuery([], load);
  const api = useOrbitApi();
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onFile = (file: File) => {
    if (!isAllowedPicture(file)) return setError(NOT_A_PICTURE_TEXT);
    setError(null);
    setIsBusy(true);
    void (async () => {
      await (async () => {
        const blob = await downscalePicture(file);
        if (blob.size > MAX_BYTES) return setError(TOO_BIG_TEXT);
        const added = await api.backgrounds.add(blob, safeSuggestedName(file.name));
        props.update({ backgroundImage: added.name });
        query.reload();
      })().catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "Could not add the picture.");
      }).finally(() => {
        setIsBusy(false);
      });
    })();
  };
  const onRemove = () => {
    const name = props.values.backgroundImage;
    if (name === null) return;
    setError(null);
    setIsBusy(true);
    void (async () => {
      await (async () => {
        await api.backgrounds.remove(name);
        props.update({ backgroundImage: null });
        query.reload();
      })().catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "Could not remove the picture.");
      }).finally(() => {
        setIsBusy(false);
      });
    })();
  };
  const files: BackgroundFilesState =
    query.status === "ready"
      ? { status: "ready", items: query.data }
      : query.status === "error"
        ? { status: "error", message: query.error.message }
        : { status: "loading" };
  return <BackgroundPictureView {...props} files={files} manage={{ busy: isBusy, error, onFile, onRemove }} />;
}
