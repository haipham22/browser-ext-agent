import { z } from 'zod';

/**
 * File attach (R10, D52): the server reads local files from an allowlisted dir
 * and ships their bytes to the extension, which hands them to the page as a
 * File/DataTransfer — the bytes never pass through the agent's context.
 */

/** input = set input[type=file].files; paste / drop = synthetic ClipboardEvent / DragEvent; auto = input if the target is a file input, else paste. */
export const ATTACH_MODES = ['auto', 'input', 'paste', 'drop'] as const;
export type AttachMode = (typeof ATTACH_MODES)[number];

/** Limits keep a frame (base64 = 4/3 of the bytes) well under the 32 MiB WS cap. */
export const ATTACH_LIMITS = {
  maxFiles: 10,
  maxFileBytes: 10 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
} as const;

export const attachFileSchema = z.object({
  name: z.string().min(1).max(255),
  mime: z.string().min(1).max(100),
  b64: z
    .string()
    .max(Math.ceil(ATTACH_LIMITS.maxFileBytes / 3) * 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
});
export type AttachFile = z.infer<typeof attachFileSchema>;
