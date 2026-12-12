import React, { useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type {
  CodeLanguage,
  CodeNode as CodeNodeModel,
  PortSide,
  ViewportState,
} from '../../../types/nodal';
import type { CanvasToastPayload } from '../CanvasWorkspace';
import type { AiActiveNodeHighlight } from '../../../state/aiChoreographer';
import { NodeCard } from './NodeCard';

export interface CodeNodeProps {
  node: CodeNodeModel;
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
    patch: Partial<CodeNodeModel['data']>,
    recordHistory?: boolean,
  ) => void;
  onNotify?: (toast: CanvasToastPayload) => void;
}

const LANGUAGES: Array<{ value: CodeLanguage; label: string }> = [
  { value: 'luau', label: 'Luau' },
  { value: 'typescript', label: 'TypeScript' },
  { value: 'rust', label: 'Rust' },
  { value: 'json', label: 'JSON' },
  { value: 'css', label: 'CSS' },
  { value: 'plain', label: 'Plain' },
];

const KEYWORDS: Record<CodeLanguage, Set<string>> = {
  luau: new Set([
    'local', 'function', 'end', 'if', 'then', 'else', 'elseif', 'for', 'in',
    'do', 'while', 'repeat', 'until', 'return', 'break', 'continue', 'and',
    'or', 'not', 'true', 'false', 'nil', 'type', 'export',
  ]),
  typescript: new Set([
    'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'of',
    'in', 'while', 'switch', 'case', 'break', 'continue', 'import', 'export',
    'from', 'default', 'interface', 'type', 'enum', 'class', 'extends',
    'implements', 'async', 'await', 'try', 'catch', 'throw', 'new', 'true',
    'false', 'null', 'undefined', 'as', 'readonly',
  ]),
  rust: new Set([
    'fn', 'let', 'mut', 'pub', 'struct', 'enum', 'impl', 'trait', 'for', 'in',
    'while', 'loop', 'if', 'else', 'match', 'return', 'use', 'mod', 'crate',
    'const', 'static', 'where', 'async', 'await', 'move', 'ref', 'self',
    'Self', 'true', 'false', 'Some', 'None', 'Ok', 'Err',
  ]),
  json: new Set(['true', 'false', 'null']),
  css: new Set(['@media', '@keyframes', 'from', 'to', 'var', 'calc', 'rgb', 'rgba']),
  plain: new Set(),
};

const BUILTIN_TYPES = new Set([
  'Player', 'Instance', 'TweenInfo', 'UIScale', 'GuiButton', 'Vector3',
  'CFrame', 'Color3', 'UDim2', 'Enum', 'string', 'number', 'boolean', 'void',
  'Promise', 'Record', 'Array', 'String', 'Vec', 'Result', 'Option', 'u32',
  'u64', 'usize', 'f32', 'f64', 'bool',
]);

interface Token {
  kind: 'plain' | 'kw' | 'str' | 'num' | 'fn' | 'type' | 'com';
  text: string;
}

function tokenizeCode(code: string, lang: CodeLanguage): Token[] {
  if (lang === 'plain' || !code) {
    return [{ kind: 'plain', text: code }];
  }

  const kwSet = KEYWORDS[lang];
  const tokens: Token[] = [];
  const commentPrefix = lang === 'luau' ? '--' : '//';

  const pattern =
    lang === 'luau'
      ? /(--[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
      : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|@[A-Za-z-]+|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(code)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'plain', text: code.slice(lastIndex, match.index) });
    }
    const word = match[0];
    const nextChar = code[match.index + word.length];

    if (word.startsWith(commentPrefix) || word.startsWith('/*')) {
      tokens.push({ kind: 'com', text: word });
    } else if (word[0] === '"' || word[0] === "'" || word[0] === '`') {
      tokens.push({ kind: 'str', text: word });
    } else if (/^\d/.test(word)) {
      tokens.push({ kind: 'num', text: word });
    } else if (kwSet.has(word)) {
      tokens.push({ kind: 'kw', text: word });
    } else if (BUILTIN_TYPES.has(word)) {
      tokens.push({ kind: 'type', text: word });
    } else if (nextChar === '(') {
      tokens.push({ kind: 'fn', text: word });
    } else {
      tokens.push({ kind: 'plain', text: word });
    }

    lastIndex = match.index + word.length;
  }

  if (lastIndex < code.length) {
    tokens.push({ kind: 'plain', text: code.slice(lastIndex) });
  }
  return tokens;
}

export const CodeNode: React.FC<CodeNodeProps> = ({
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
  onNotify,
}) => {
  const [copied, setCopied] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const historyRecordedForSessionRef = useRef(false);

  const tokens = useMemo(
    () => tokenizeCode(node.data.code, node.data.language),
    [node.data.code, node.data.language],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(node.data.code);
      setCopied(true);
      onNotify?.({ title: 'Code copied to clipboard', variant: 'info' });
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      onNotify?.({ title: 'Unable to copy code', variant: 'warning' });
    }
  };

  const syncScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    if (!preRef.current) return;
    preRef.current.scrollTop = e.currentTarget.scrollTop;
    preRef.current.scrollLeft = e.currentTarget.scrollLeft;
  };

  return (
    <NodeCard
      node={node}
      viewport={viewport}
      title={node.data.title || 'Code Snippet'}
      onTitleChange={(nextTitle) => onUpdateData(node.id, { title: nextTitle }, true)}
      headerRight={
        <>
          <select
            className="nodal-code-lang-select"
            value={node.data.language}
            disabled={node.locked}
            aria-label="Code language"
            onChange={(e) =>
              onUpdateData(
                node.id,
                { language: e.target.value as CodeLanguage },
                true,
              )
            }
          >
            {LANGUAGES.map((lang) => (
              <option key={lang.value} value={lang.value}>
                {lang.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="nodal-node-icon-btn"
            title="Copy code"
            aria-label="Copy code snippet"
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <Check size={12} color="var(--status-saved)" />
            ) : (
              <Copy size={12} />
            )}
          </button>
        </>
      }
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
      <div className="nodal-code-surface">
        <pre ref={preRef} className="nodal-code-pre" aria-hidden="true">
          {tokens.map((tok, i) =>
            tok.kind === 'plain' ? (
              <React.Fragment key={i}>{tok.text}</React.Fragment>
            ) : (
              <span key={i} className={`syn-${tok.kind}`}>
                {tok.text}
              </span>
            ),
          )}
          {'\n'}
        </pre>
        <textarea
          className="nodal-code-textarea"
          value={node.data.code}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          disabled={node.locked}
          aria-label="Code editor"
          onScroll={syncScroll}
          onFocus={() => {
            historyRecordedForSessionRef.current = false;
          }}
          onBlur={() => {
            historyRecordedForSessionRef.current = false;
          }}
          onChange={(e) => {
            const shouldRecord = !historyRecordedForSessionRef.current;
            historyRecordedForSessionRef.current = true;
            onUpdateData(node.id, { code: e.target.value }, shouldRecord);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Tab') {
              e.preventDefault();
              const el = e.currentTarget;
              const start = el.selectionStart;
              const end = el.selectionEnd;
              const next = `${node.data.code.slice(0, start)}  ${node.data.code.slice(end)}`;
              onUpdateData(node.id, { code: next }, false);
              requestAnimationFrame(() => {
                el.selectionStart = el.selectionEnd = start + 2;
              });
            }
          }}
        />
      </div>
    </NodeCard>
  );
};
