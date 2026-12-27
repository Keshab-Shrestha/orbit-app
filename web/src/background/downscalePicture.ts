// Browser only: shrink a big picture before upload. The pure rules are in pictureFile.ts.
import { MAX_BACKGROUND_BYTES } from "../orbit/api/backgroundsTypes";
import { MAX_PICTURE_SIDE, pickTargetSize, pictureType } from "./pictureFile";

const QUALITY = 0.9;

const toBlob = (canvas: HTMLCanvasElement, type: string): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY));

/**
 * The file to upload. When the longer side is over 3840 px it is drawn smaller and re-encoded (JPEG as JPEG,
 * PNG and WebP keep their type). A re-encoded copy bigger than the original is dropped when the original fits 12 MB.
 * Any failure (a format the browser cannot decode) returns the original: the service has the final say.
 */
export async function downscalePicture(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const target = pickTargetSize(bitmap.width, bitmap.height, MAX_PICTURE_SIDE);
      if (target.width === bitmap.width && target.height === bitmap.height) return file;
      const canvas = document.createElement("canvas");
      canvas.width = target.width;
      canvas.height = target.height;
      const context = canvas.getContext("2d");
      if (context === null) return file;
      context.drawImage(bitmap, 0, 0, target.width, target.height);
      const blob = await toBlob(canvas, pictureType(file) || "image/jpeg");
      if (blob === null) return file;
      return blob.size > file.size && file.size <= MAX_BACKGROUND_BYTES ? file : blob;
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}
