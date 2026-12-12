import type { NodalAssetMap, NodalDocument, NodalEdge, NodalNode } from '../types/nodal';

// The desktop command returns this projection directly. Browser mode already
// has the workspace in memory and can derive it without changing file history.
export interface PreviewNode extends Pick<NodalNode,
  'id' | 'type' | 'x' | 'y' | 'width' | 'height' | 'zIndex' | 'accent'> {
  title: string;
  body: string;
  colors: string[];
  checks: boolean[];
  media: string[];
  cover: boolean;
}

export interface PreviewGraph {
  nodes: PreviewNode[];
  edges: NodalEdge[];
  images: Record<string, string>;
}

async function thumbnail(url: string): Promise<string | null> {
  // Never visit a saved web URL just because the Home screen was opened.
  if (/^data:image\/svg\+xml[;,]/i.test(url)) return url.length <= 90000 ? url : null;
  if (!/^data:image\/(?:png|webp|jpeg|jpg)[;,]/i.test(url)) return null;

  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 192 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export async function browserPreview(doc: NodalDocument, assets: NodalAssetMap): Promise<PreviewGraph> {
  const images: Record<string, string> = Object.create(null);
  const nodes: PreviewNode[] = [];
  const attempted = new Set<string>();
  for (const node of doc.nodes.slice(0, 80)) {
    const { id, type, x, y, width, height, zIndex, accent, data } = node;
    const title = type === 'creator' ? data.name :
      type === 'post' ? data.title || data.authorName : data.title;
    const body = type === 'text' ? data.body : type === 'code' ? data.code :
      type === 'creator' ? data.summary : type === 'post' ? data.text :
      type === 'link' ? data.description : '';
    const media: string[] = [];
    let ids: (string | null | undefined)[] = [];
    if (type === 'image') ids = [data.assetId];
    if (type === 'link') ids = [data.previewAssetId];
    if (type === 'creator' || type === 'post') {
      const all = type === 'creator'
        ? [...data.attachments, ...data.posts.flatMap(post => post.attachments)]
        : data.attachments;
      ids = all.map(attachment => attachment.assetId).filter(Boolean).slice(0, 4);
    }
    for (const key of ids) {
      if (!key || !assets[key]?.dataUrl) continue;
      if (attempted.size < 8 && !attempted.has(key)) {
        attempted.add(key);
        const thumb = await thumbnail(assets[key].dataUrl);
        if (thumb) images[key] = thumb;
      }
      if (images[key]) media.push(key);
    }
    nodes.push({
      id, type, x, y, width, height, zIndex, accent, media,
      title: title?.slice(0, 52) ?? '',
      body: body?.slice(0, 200) ?? '',
      checks: type === 'checklist' ? data.items.slice(0, 6).map(item => item.done) : [],
      colors: type === 'palette' ? data.swatches.slice(0, 8).map(s => s.hex) : [],
      cover: type === 'image' && data.fit === 'cover',
    });
  }
  return { nodes, images, edges: doc.edges.slice(0, 160) };
}
