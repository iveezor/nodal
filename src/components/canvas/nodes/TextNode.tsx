import { useLive } from '../../../live/LiveSession';
import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type {
  PortSide,
  TextNode as TextNodeModel,
  ViewportState,
} from '../../../types/nodal';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';
import { NodeCard } from './NodeCard';

export interface TextNodeProps {
  node: TextNodeModel;
  viewport: ViewportState;
  selected: boolean;
  isDragging?: boolean;
  isConnectTarget?: boolean;
  aiHighlight?: AiActiveNodeHighlight | null;
  onSelect: (nodeId: string, shiftKey: boolean) => void;
  onStartDrag: (nodeId: string, e: React.PointerEvent) => void;
  onStartResize: (nodeId: string, e: React.PointerEvent) => void;
  onStartConnect: (nodeId: string, side: PortSide, e: React.PointerEvent) => void;
  onContextMenu: (nodeId: string, e: React.MouseEvent) => void;
  onUpdateData: (
    id: string,
    patch: Partial<TextNodeModel['data']>,
    recordHistory?: boolean,
  ) => void;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      tokens.push(
        <code key={key++} className="nodal-md-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**')) {
      tokens.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('*')) {
      tokens.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

function renderMarkdownBlocks(body: string): React.ReactNode {
  const lines = body.split('\n');
  return lines.map((rawLine, index) => {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return <div key={index} style={{ height: 4 }} />;
    }
    if (trimmed.startsWith('## ')) {
      return (
        <h4 key={index} className="nodal-md-h2">
          {renderInlineMarkdown(trimmed.slice(3))}
        </h4>
      );
    }
    if (trimmed.startsWith('# ')) {
      return (
        <h3 key={index} className="nodal-md-h1">
          {renderInlineMarkdown(trimmed.slice(2))}
        </h3>
      );
    }
    if (/^[-*•]\s+/.test(trimmed)) {
      const content = trimmed.replace(/^[-*•]\s+/, '');
      return (
        <div key={index} className="nodal-md-li">
          <span className="nodal-md-bullet" aria-hidden="true" />
          <span>{renderInlineMarkdown(content)}</span>
        </div>
      );
    }
    return (
      <p key={index} className="nodal-md-p">
        {renderInlineMarkdown(rawLine)}
      </p>
    );
  });
}

export const TextNode: React.FC<TextNodeProps> = ({
  node,
  viewport,
  selected,
  isDragging,
  isConnectTarget,
  aiHighlight,
  onSelect,
  onStartDrag,
  onStartResize,
  onStartConnect,
  onContextMenu,
  onUpdateData,
}) => {
  const live = !!useLive()?.room;
  const [editingBody, setEditingBody] = useState(false);
  const [draftBody, setDraftBody] = useState(node.data.body);
  const [tagDraft, setTagDraft] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!editingBody) {
      setDraftBody(node.data.body);
    }
  }, [node.data.body, editingBody]);

  useEffect(() => {
    if (editingBody && textareaRef.current) {
      textareaRef.current.focus();
      const len = textareaRef.current.value.length;
      textareaRef.current.setSelectionRange(len, len);
    }
  }, [editingBody]);

  const commitBody = () => {
    setEditingBody(false);
    if (!live && draftBody !== node.data.body) {
      onUpdateData(node.id, { body: draftBody }, true);
    }
  };

  const addTag = () => {
    const clean = tagDraft.trim().replace(/^#+/, '').toLowerCase();
    setTagDraft('');
    if (!clean || node.data.tags.includes(clean)) return;
    onUpdateData(node.id, { tags: [...node.data.tags, clean] }, true);
  };

  const removeTag = (tag: string) => {
    onUpdateData(
      node.id,
      { tags: node.data.tags.filter((t) => t !== tag) },
      true,
    );
  };

  return (
    <NodeCard
      node={node}
      viewport={viewport}
      title={node.data.title || 'Untitled Note'}
      onTitleChange={(nextTitle) => onUpdateData(node.id, { title: nextTitle }, true)}
      headerRight={<span className="nodal-node-pill">note</span>}
      selected={selected}
      isDragging={isDragging}
      isConnectTarget={isConnectTarget}
      aiHighlight={aiHighlight}
      onSelect={onSelect}
      onStartDrag={onStartDrag}
      onStartResize={onStartResize}
      onStartConnect={onStartConnect}
      onContextMenu={onContextMenu}
    >
      {editingBody ? (
        <textarea
          ref={textareaRef}
          className="nodal-text-editor"
          value={live ? node.data.body : draftBody}
          placeholder="Write markdown notes (# Heading, **bold**, *italic*, - bullets, `code`)..."
          onChange={(e) => live ? onUpdateData(node.id, { body: e.target.value }, false) : setDraftBody(e.target.value)}
          onBlur={commitBody}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              commitBody();
            }
          }}
        />
      ) : (
        <div
          className="nodal-text-preview"
          data-nodal-interactive="true"
          onClick={(e) => {
            if (node.locked) return;
            e.stopPropagation();
            setEditingBody(true);
          }}
        >
          {node.data.body.trim() ? (
            renderMarkdownBlocks(node.data.body)
          ) : (
            <span className="nodal-text-placeholder">
              Click to write markdown notes...
            </span>
          )}
        </div>
      )}

      <div className="nodal-tags-row" data-nodal-interactive="true">
        {node.data.tags.map((tag) => (
          <span key={tag} className="nodal-tag-chip">
            #{tag}
            {!node.locked && (
              <button
                type="button"
                className="nodal-tag-remove"
                aria-label={`Remove tag ${tag}`}
                onClick={() => removeTag(tag)}
              >
                <X size={10} />
              </button>
            )}
          </span>
        ))}
        {!node.locked && (
          <input
            className="nodal-tag-input"
            value={tagDraft}
            placeholder="+ tag"
            aria-label="Add tag"
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addTag();
              }
            }}
            onBlur={addTag}
          />
        )}
      </div>
    </NodeCard>
  );
};
