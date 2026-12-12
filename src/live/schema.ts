import { z } from 'zod';
import type { NodalEdge, NodalNode } from '../types/nodal';

const str = z.string();
const id = str
  .min(1)
  .max(256)
  .refine((value) => !['__proto__', 'prototype', 'constructor'].includes(value));
const coord = z.number().min(-1e8).max(1e8);
const dimension = z.number().int().min(0).max(0xffffffff);
const side = z.enum(['left', 'right', 'top', 'bottom']);
const tags = z.array(str);
const link = str.refine((s) => !/^\s*(?:file|javascript|vbscript|tauri|ipc|nodal):/i.test(s));
const platform = z.enum([
  'twitter',
  'artstation',
  'dribbble',
  'behance',
  'github',
  'youtube',
  'web',
]);
const attachment = z.object({
  id,
  kind: z.enum(['image', 'video']),
  url: link,
  thumbnailUrl: link.optional(),
  assetId: id.optional(),
  alt: str.optional(),
  width: dimension.optional(),
  height: dimension.optional(),
  durationSec: coord.optional(),
});
const attachments = z.array(attachment);
const data = {
  text: z.object({ title: str, body: str, tags }),
  code: z.object({
    title: str,
    language: z.enum(['plain', 'luau', 'typescript', 'json', 'css', 'rust']),
    code: str,
  }),
  group: z.object({ title: str, subtitle: str.optional() }),
  checklist: z.object({
    title: str,
    items: z.array(z.object({ id, text: str, done: z.boolean() })),
  }),
  palette: z.object({ title: str, swatches: z.array(z.object({ id, hex: str, label: str })) }),
  image: z.object({
    title: str,
    caption: str,
    assetId: id.nullable(),
    fit: z.enum(['cover', 'contain']).optional(),
    naturalWidth: dimension.optional(),
    naturalHeight: dimension.optional(),
    tags,
  }),
  link: z.object({
    url: link,
    title: str,
    description: str,
    author: str.optional(),
    handle: str.optional(),
    siteName: str.optional(),
    faviconUrl: link.optional(),
    previewImage: link.optional(),
    previewAssetId: id.nullish(),
    isTwitter: z.boolean(),
    note: str,
    tags,
  }),
  post: z.object({
    platform,
    url: link,
    authorName: str,
    authorHandle: str,
    authorAvatar: link.optional(),
    title: str.optional(),
    text: str,
    publishedAt: str.optional(),
    attachments,
    note: str,
    tags,
    fetchedAt: str.optional(),
  }),
  creator: z.object({
    platform,
    url: link,
    name: str,
    handle: str,
    avatarUrl: link.optional(),
    bannerUrl: link.optional(),
    bio: str,
    summary: str,
    aiNotes: str,
    attachments,
    tags,
    expanded: z.boolean().optional(),
    statsLabel: str.optional(),
    fetchedAt: str.optional(),
    posts: z.array(
      z.object({
        id,
        url: link,
        title: str.optional(),
        text: str,
        publishedAt: str.optional(),
        attachments,
      }),
    ),
  }),
};
const node = z.object({
  id,
  type: z.enum([
    'text',
    'code',
    'group',
    'checklist',
    'palette',
    'image',
    'link',
    'post',
    'creator',
  ]),
  x: coord,
  y: coord,
  width: coord.positive(),
  height: coord.positive(),
  zIndex: z.number().int(),
  accent: z.enum(['default', 'blue', 'teal', 'amber', 'rose', 'violet']).optional(),
  locked: z.boolean().optional(),
  createdAt: str,
  updatedAt: str,
  data: z.unknown(),
});

export function validateNode(value: unknown): NodalNode {
  const parsed = node.parse(value);
  return { ...parsed, data: data[parsed.type].parse(parsed.data) } as NodalNode;
}
export const edge: z.ZodType<NodalEdge> = z.object({
  id,
  fromNodeId: id,
  toNodeId: id,
  fromSide: side,
  toSide: side,
  label: str.optional(),
  style: z.enum(['solid', 'dashed']).optional(),
});
export const asset = z
  .object({
    mimeType: str.regex(/^image\/[a-z0-9.+-]+$/i),
    dataUrl: str.regex(/^data:image\/[a-z0-9.+-]+(?:;charset=[a-z0-9-]+)?;base64,/i),
  })
  .strict()
  .refine(({ dataUrl, mimeType }) => {
    if (!dataUrl.startsWith('data:' + mimeType + ';')) return false;
    const body = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (!body.length || body.length % 4 !== 0 || /[^a-zA-Z0-9+/=]/.test(body)) return false;
    // Check canonical padding without decoding multi-megabyte images twice.
    if (body.slice(0, -2).includes('=')) return false;
    try {
      return btoa(atob(body.slice(-4))) === body.slice(-4);
    } catch {
      return false;
    }
  });
export const assetId = id;
export const profileSchema = z.object({
  name: str
    .trim()
    .min(1)
    .max(32)
    .regex(/^[^\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]+$/),
  color: z.enum(['blue', 'violet', 'teal', 'rose', 'amber', 'indigo']),
});
export type Profile = z.infer<typeof profileSchema>;
