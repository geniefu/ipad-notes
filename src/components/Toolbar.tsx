import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Download,
  Eraser,
  FolderOpen,
  Hand,
  Highlighter,
  Maximize2,
  Minus,
  MousePointer2,
  Pen,
  Plus,
  Redo2,
  RotateCw,
  Save,
  Scissors,
  Shapes,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Wand2,
  X,
} from 'lucide-react';
import {
  PRESET_COLORS,
  STROKE_WIDTH_PRESETS,
  type AnnotationItem,
  type RectFillMode,
  type ToolType,
} from '../types/annotation';

interface ToolbarProps {
  hasDocument: boolean;
  fileName: string;
  tool: ToolType;
  color: string;
  strokeWidth: number;
  rectFillMode: RectFillMode;
  lockSquare: boolean;
  pencilOnly: boolean;
  zoomScale: number;
  canUndo: boolean;
  canRedo: boolean;
  isSaving: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onSelectTool: (tool: ToolType) => void;
  onSelectColor: (color: string) => void;
  onSelectWidth: (width: number) => void;
  onSelectRectFillMode: (mode: RectFillMode) => void;
  onToggleLockSquare: () => void;
  onTogglePencilOnly: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onClearPage: () => void;
  onOpenFile: () => void;
  onSavePdf: () => void;
  onSaveProject: () => void;
  onCloseFile: () => void;
  selectedItem: AnnotationItem | null;
  hasClipboard: boolean;
  onCopySelected: () => void;
  onPasteClipboard: () => void;
  onRotateSelected90: () => void;
  onFlipSelectedArrow: () => void;
  onDeleteSelected: () => void;
}

type MenuKind = 'file' | 'shapes' | 'extras';

const SHAPE_TOOLS: { id: ToolType; label: string; desc: string; icon: React.ReactNode }[] = [
  {
    id: 'line',
    label: '直線',
    desc: '繪製精準直線',
    icon: <Minus size={17} style={{ transform: 'rotate(-45deg)' }} />,
  },
  {
    id: 'dashed-line',
    label: '虛直線',
    desc: '繪製輔助線或對稱軸',
    icon: (
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeDasharray="4 4">
        <line x1="4" y1="20" x2="20" y2="4" />
      </svg>
    ),
  },
  { id: 'arrow', label: '箭頭', desc: '標示重點方向', icon: <ArrowUpRight size={17} /> },
  { id: 'rect', label: '方框', desc: '框線・半透明・實心遮答案', icon: <Square size={17} /> },
];

const EXTRA_TOOLS: { id: ToolType; label: string; desc: string; icon: React.ReactNode }[] = [
  { id: 'snip', label: '區域截圖', desc: '框選並複製到其他頁貼上', icon: <Scissors size={17} /> },
  { id: 'laser', label: '鐳射筆', desc: '教學指引用紅光軌跡', icon: <Sparkles size={17} /> },
  { id: 'pan', label: '手掌移動', desc: '單指拖曳移動頁面', icon: <Hand size={17} /> },
];

const QUICK_COLORS = [
  { name: '紅色', value: '#ef4444' },
  { name: '藍色', value: '#2563eb' },
  { name: '橘色', value: '#f97316' },
  { name: '紫色', value: '#9333ea' },
  { name: '黃色', value: '#facc15' },
] as const;

export const Toolbar: React.FC<ToolbarProps> = ({
  hasDocument,
  fileName,
  tool,
  color,
  strokeWidth,
  rectFillMode,
  lockSquare,
  pencilOnly,
  zoomScale,
  canUndo,
  canRedo,
  isSaving,
  collapsed,
  onToggleCollapsed,
  onSelectTool,
  onSelectColor,
  onSelectWidth,
  onSelectRectFillMode,
  onToggleLockSquare,
  onTogglePencilOnly,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onUndo,
  onRedo,
  onClearPage,
  onOpenFile,
  onSavePdf,
  onSaveProject,
  onCloseFile,
  selectedItem,
  hasClipboard,
  onCopySelected,
  onPasteClipboard,
  onRotateSelected90,
  onFlipSelectedArrow,
  onDeleteSelected,
}) => {
  const [openMenu, setOpenMenu] = useState<{ kind: MenuKind; top: number; left: number } | null>(
    null
  );
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Close open dropdown on outside click, Escape, or window resize
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    const onResize = () => setOpenMenu(null);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [openMenu]);

  const toggleMenu = (kind: MenuKind, e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (openMenu?.kind === kind) {
      setOpenMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = kind === 'file' ? 236 : 224;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));
    setOpenMenu({ kind, top: rect.bottom + 6, left });
  };

  const activeShape = SHAPE_TOOLS.find((t) => t.id === tool) ?? null;
  const activeExtra = EXTRA_TOOLS.find((t) => t.id === tool) ?? null;

  const isEditingSelected = hasDocument && tool === 'select' && selectedItem !== null;
  const isSelectedImage = isEditingSelected && selectedItem.kind === 'image';
  const showSelectHintBar = hasDocument && tool === 'select' && selectedItem === null;
  const showSnipHintBar = hasDocument && tool === 'snip';
  const showColorAndWidth =
    hasDocument &&
    (isEditingSelected ||
      tool === 'pen' ||
      tool === 'highlighter' ||
      tool === 'line' ||
      tool === 'dashed-line' ||
      tool === 'arrow' ||
      tool === 'rect');

  const displayColor =
    isEditingSelected && selectedItem.kind !== 'image' ? selectedItem.color : color;
  const displayWidth =
    isEditingSelected && selectedItem.kind !== 'image'
      ? selectedItem.kind === 'highlighter'
        ? selectedItem.width / 3.6
        : selectedItem.width
      : strokeWidth;
  const displayRectFillMode =
    isEditingSelected && selectedItem.kind === 'rect' ? selectedItem.fillMode : rectFillMode;
  const showRectStyleControls =
    tool === 'rect' || (isEditingSelected && selectedItem.kind === 'rect');

  if (collapsed && hasDocument) {
    const handleQuickColor = (hex: string) => {
      if (tool !== 'pen' && tool !== 'highlighter') {
        onSelectTool('pen');
      }
      onSelectColor(hex);
    };

    return (
      <div
        className="toolbar-collapsed-pill"
        onPointerDown={(e) => e.stopPropagation()}
        aria-label="全螢幕快速工具列"
      >
        <div className="quick-group">
          <button
            type="button"
            className={`quick-tool-btn ${tool === 'pen' ? 'active' : ''}`}
            onClick={() => onSelectTool('pen')}
            title="原子筆"
            aria-label="原子筆"
            aria-pressed={tool === 'pen'}
          >
            <Pen size={16} />
          </button>
          <button
            type="button"
            className={`quick-tool-btn ${tool === 'highlighter' ? 'active' : ''}`}
            onClick={() => onSelectTool('highlighter')}
            title="螢光筆"
            aria-label="螢光筆"
            aria-pressed={tool === 'highlighter'}
          >
            <Highlighter size={16} />
          </button>
          <button
            type="button"
            className={`quick-tool-btn ${tool === 'laser' ? 'active' : ''}`}
            onClick={() => onSelectTool('laser')}
            title="鐳射筆"
            aria-label="鐳射筆"
            aria-pressed={tool === 'laser'}
          >
            <Sparkles size={16} />
          </button>
        </div>

        <span className="quick-divider" />

        <div className="quick-group" aria-label="快速顏色">
          {QUICK_COLORS.map((c) => {
            const isSelected =
              (tool === 'pen' || tool === 'highlighter') &&
              color.toLowerCase() === c.value.toLowerCase();
            return (
              <button
                key={c.value}
                type="button"
                className={`color-dot quick-color-dot ${isSelected ? 'selected' : ''}`}
                style={{ backgroundColor: c.value }}
                onClick={() => handleQuickColor(c.value)}
                title={c.name}
                aria-label={c.name}
              />
            );
          })}
        </div>

        <span className="quick-divider" />

        <button
          type="button"
          className="quick-expand-btn"
          onClick={onToggleCollapsed}
          title="展開完整工具列"
          aria-label="展開完整工具列"
        >
          <ChevronDown size={16} />
          <span className="pill-label">展開</span>
        </button>
      </div>
    );
  }

  return (
    <header className="toolbar-shell">
      <div className="toolbar-main-row">
        <div className="toolbar-main">
          {/* File menu dropdown */}
          <div className="toolbar-group">
            <button
              type="button"
              className={`tool-btn dropdown-trigger ${openMenu?.kind === 'file' ? 'active' : ''}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => toggleMenu('file', e)}
              aria-expanded={openMenu?.kind === 'file'}
              title="檔案操作（開啟、存檔 PDF、存可編輯檔、關閉）"
            >
              <FolderOpen size={17} />
              <span className="btn-text always-show">{isSaving ? '匯出中…' : '檔案'}</span>
              <ChevronDown size={14} className="chevron-icon" />
            </button>
          </div>

          {hasDocument && (
            <>
              <div className="toolbar-divider" />

              {/* Core high-frequency tools + grouped dropdowns */}
              <div className="toolbar-group">
                <button
                  type="button"
                  className={`tool-btn ${tool === 'select' ? 'active' : ''}`}
                  onClick={() => onSelectTool('select')}
                  title="選取與調整物件 (V)"
                  aria-pressed={tool === 'select'}
                >
                  <MousePointer2 size={18} />
                  <span className="btn-text">選取</span>
                </button>

                <button
                  type="button"
                  className={`tool-btn ${tool === 'pen' ? 'active' : ''}`}
                  onClick={() => onSelectTool('pen')}
                  title="原子筆"
                  aria-pressed={tool === 'pen'}
                >
                  <Pen size={18} />
                  <span className="btn-text">原子筆</span>
                </button>

                <button
                  type="button"
                  className={`tool-btn ${tool === 'highlighter' ? 'active' : ''}`}
                  onClick={() => onSelectTool('highlighter')}
                  title="螢光筆"
                  aria-pressed={tool === 'highlighter'}
                >
                  <Highlighter size={18} />
                  <span className="btn-text">螢光筆</span>
                </button>

                {/* Shapes dropdown: Line / Arrow / Rect */}
                <button
                  type="button"
                  className={`tool-btn dropdown-trigger ${activeShape || openMenu?.kind === 'shapes' ? 'active' : ''}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => toggleMenu('shapes', e)}
                  aria-expanded={openMenu?.kind === 'shapes'}
                  title="圖形工具（直線、箭頭、方框）"
                >
                  {activeShape ? activeShape.icon : <Shapes size={18} />}
                  <span className="btn-text">{activeShape ? activeShape.label : '圖形'}</span>
                  <ChevronDown size={13} className="chevron-icon" />
                </button>

                <button
                  type="button"
                  className={`tool-btn ${tool === 'eraser' ? 'active' : ''}`}
                  onClick={() => onSelectTool('eraser')}
                  title="橡皮擦"
                  aria-pressed={tool === 'eraser'}
                >
                  <Eraser size={18} />
                  <span className="btn-text">橡皮擦</span>
                </button>

                {/* Extras dropdown: Snip / Laser / Pan */}
                <button
                  type="button"
                  className={`tool-btn dropdown-trigger ${activeExtra || openMenu?.kind === 'extras' ? 'active' : ''}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => toggleMenu('extras', e)}
                  aria-expanded={openMenu?.kind === 'extras'}
                  title="更多工具（區域截圖、鐳射筆、手掌移動）"
                >
                  {activeExtra ? activeExtra.icon : <Scissors size={18} />}
                  <span className="btn-text">{activeExtra ? activeExtra.label : '工具'}</span>
                  <ChevronDown size={13} className="chevron-icon" />
                </button>
              </div>

              <div className="toolbar-divider" />

              {/* Paste (contextual) + Undo / Redo + Zoom + Palm rejection */}
              <div className="toolbar-group">
                {hasClipboard && (
                  <button
                    type="button"
                    className="tool-btn active-green"
                    onClick={onPasteClipboard}
                    title="貼上已截取的圖片或複製的物件（Cmd/Ctrl + V）"
                  >
                    <ClipboardPaste size={17} />
                    <span className="btn-text always-show">貼上</span>
                  </button>
                )}

                <button
                  type="button"
                  className="icon-btn"
                  disabled={!canUndo}
                  onClick={onUndo}
                  title="復原"
                  aria-label="復原"
                >
                  <Undo2 size={18} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={!canRedo}
                  onClick={onRedo}
                  title="重做"
                  aria-label="重做"
                >
                  <Redo2 size={18} />
                </button>

                <div className="zoom-pill">
                  <button type="button" className="zoom-step-btn" onClick={onZoomOut} aria-label="縮小">
                    <Minus size={14} />
                  </button>
                  <button
                    type="button"
                    className={`zoom-reset-btn ${Math.abs(zoomScale - 1) > 0.02 ? 'is-zoomed' : ''}`}
                    onClick={onZoomReset}
                    title="一鍵還原 100%"
                  >
                    {Math.round(zoomScale * 100)}%
                  </button>
                  <button type="button" className="zoom-step-btn" onClick={onZoomIn} aria-label="放大">
                    <Plus size={14} />
                  </button>
                </div>

                <button
                  type="button"
                  className={`tool-btn pencil-toggle ${pencilOnly ? 'active-green' : ''}`}
                  onClick={onTogglePencilOnly}
                  title={
                    pencilOnly
                      ? '防誤觸已開啟：Apple Pencil 書寫，手指滑動與縮放'
                      : '防誤觸已關閉：手指與觸控筆皆可書寫'
                  }
                >
                  <Wand2 size={16} />
                  <span className="btn-text">{pencilOnly ? '僅筆寫' : '筆+手'}</span>
                </button>
              </div>
            </>
          )}
        </div>

        {hasDocument && (
          <div className="toolbar-collapse-pin">
            <button
              type="button"
              className="icon-btn"
              onClick={onToggleCollapsed}
              title="收合工具列"
              aria-label="收合工具列"
            >
              <ChevronUp size={18} />
            </button>
          </div>
        )}
      </div>

      {/* Floating dropdown popover (fixed so horizontal scroll never clips it) */}
      {openMenu && (
        <div
          ref={menuRef}
          className="toolbar-dropdown-menu"
          style={{ top: `${openMenu.top}px`, left: `${openMenu.left}px` }}
          onPointerDown={(e) => e.stopPropagation()}
          role="menu"
        >
          {openMenu.kind === 'file' && (
            <>
              <button
                type="button"
                className="dropdown-item"
                onClick={() => {
                  setOpenMenu(null);
                  onOpenFile();
                }}
              >
                <FolderOpen size={17} />
                <div className="dropdown-item-text">
                  <span className="dropdown-item-title">開啟檔案</span>
                  <span className="dropdown-item-desc">PDF、單張／多張圖片、.pdfnote</span>
                </div>
              </button>

              {hasDocument && (
                <>
                  <div className="dropdown-sep" />
                  <button
                    type="button"
                    className="dropdown-item"
                    disabled={isSaving}
                    onClick={() => {
                      setOpenMenu(null);
                      onSavePdf();
                    }}
                  >
                    <Download size={17} />
                    <div className="dropdown-item-text">
                      <span className="dropdown-item-title">存檔為標準 PDF</span>
                      <span className="dropdown-item-desc">合併畫記，適合分享或列印</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    className="dropdown-item"
                    disabled={isSaving}
                    onClick={() => {
                      setOpenMenu(null);
                      onSaveProject();
                    }}
                  >
                    <Save size={17} />
                    <div className="dropdown-item-text">
                      <span className="dropdown-item-title">存為可編輯檔 (.pdfnote)</span>
                      <span className="dropdown-item-desc">保留所有物件，日後可繼續修改</span>
                    </div>
                  </button>

                  <div className="dropdown-sep" />

                  <button
                    type="button"
                    className="dropdown-item danger"
                    onClick={() => {
                      setOpenMenu(null);
                      onClearPage();
                    }}
                  >
                    <Trash2 size={17} />
                    <div className="dropdown-item-text">
                      <span className="dropdown-item-title">清除本頁筆記</span>
                      <span className="dropdown-item-desc">清空目前頁面的所有畫記</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    className="dropdown-item danger"
                    onClick={() => {
                      setOpenMenu(null);
                      onCloseFile();
                    }}
                  >
                    <X size={17} />
                    <div className="dropdown-item-text">
                      <span className="dropdown-item-title">關閉目前檔案</span>
                      <span className="dropdown-item-desc">回到匯入畫面</span>
                    </div>
                  </button>
                </>
              )}
            </>
          )}

          {openMenu.kind === 'shapes' &&
            SHAPE_TOOLS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`dropdown-item ${tool === item.id ? 'selected' : ''}`}
                onClick={() => {
                  onSelectTool(item.id);
                  setOpenMenu(null);
                }}
              >
                {item.icon}
                <div className="dropdown-item-text">
                  <span className="dropdown-item-title">{item.label}</span>
                  <span className="dropdown-item-desc">{item.desc}</span>
                </div>
              </button>
            ))}

          {openMenu.kind === 'extras' &&
            EXTRA_TOOLS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`dropdown-item ${tool === item.id ? 'selected' : ''}`}
                onClick={() => {
                  onSelectTool(item.id);
                  setOpenMenu(null);
                }}
              >
                {item.icon}
                <div className="dropdown-item-text">
                  <span className="dropdown-item-title">{item.label}</span>
                  <span className="dropdown-item-desc">{item.desc}</span>
                </div>
              </button>
            ))}
        </div>
      )}

      {showSelectHintBar && (
        <div className="toolbar-sub toolbar-sub-hint">
          <span className="select-hint-text">
            點選物件可移動、縮放、旋轉或調整方向；長按實心色塊 1 秒可移除遮罩
          </span>
          {hasClipboard && (
            <button type="button" className="square-lock-btn selected" onClick={onPasteClipboard}>
              <ClipboardPaste size={14} />
              <span>貼上到本頁</span>
            </button>
          )}
          {fileName && <span className="file-badge" title={fileName}>{fileName}</span>}
        </div>
      )}

      {showSnipHintBar && (
        <div className="toolbar-sub toolbar-sub-hint">
          <span className="select-hint-text">
            拖曳框選頁面區域即可截圖複製；切到其他頁點「貼上」即可貼入並自由移動縮放
          </span>
          {hasClipboard && (
            <button type="button" className="square-lock-btn selected" onClick={onPasteClipboard}>
              <ClipboardPaste size={14} />
              <span>貼上到本頁</span>
            </button>
          )}
          {fileName && <span className="file-badge" title={fileName}>{fileName}</span>}
        </div>
      )}

      {/* Contextual sub-bar: colors, stroke width, rectangle outline/fill & selected item actions */}
      {showColorAndWidth && (
        <div className="toolbar-sub">
          {!isSelectedImage && (
            <>
              <div className="sub-group" aria-label="顏色選擇">
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    className={`color-dot ${displayColor.toLowerCase() === c.value.toLowerCase() ? 'selected' : ''}`}
                    style={{ backgroundColor: c.value }}
                    onClick={() => onSelectColor(c.value)}
                    title={c.name}
                    aria-label={c.name}
                  />
                ))}
                <label className="custom-color-wrap" title="自訂顏色">
                  <input
                    type="color"
                    value={displayColor}
                    onChange={(e) => onSelectColor(e.target.value)}
                    aria-label="自訂顏色"
                  />
                  <span className="custom-color-ring" style={{ backgroundColor: displayColor }} />
                </label>
              </div>

              <div className="sub-divider" />

              <div className="sub-group" aria-label="筆畫粗細">
                {STROKE_WIDTH_PRESETS.map((preset, idx) => (
                  <button
                    key={preset.label}
                    type="button"
                    className={`width-btn ${Math.abs(displayWidth - preset.value) < 0.0005 ? 'selected' : ''}`}
                    onClick={() => onSelectWidth(preset.value)}
                    title={`粗細：${preset.label}`}
                  >
                    <span
                      className="width-dot"
                      style={{
                        width: `${5 + idx * 3}px`,
                        height: `${5 + idx * 3}px`,
                        backgroundColor: displayColor,
                      }}
                    />
                  </button>
                ))}
              </div>
            </>
          )}

          {showRectStyleControls && (
            <>
              <div className="sub-divider" />
              <div className="sub-group segmented" aria-label="方框樣式">
                <button
                  type="button"
                  className={`seg-btn ${displayRectFillMode === 'outline' ? 'selected' : ''}`}
                  onClick={() => onSelectRectFillMode('outline')}
                >
                  框線
                </button>
                <button
                  type="button"
                  className={`seg-btn ${displayRectFillMode === 'translucent' ? 'selected' : ''}`}
                  onClick={() => onSelectRectFillMode('translucent')}
                >
                  半透明填滿
                </button>
                <button
                  type="button"
                  className={`seg-btn ${displayRectFillMode === 'solid' ? 'selected' : ''}`}
                  onClick={() => onSelectRectFillMode('solid')}
                >
                  實心填滿
                </button>
              </div>

              {tool === 'rect' && (
                <button
                  type="button"
                  className={`square-lock-btn ${lockSquare ? 'selected' : ''}`}
                  onClick={onToggleLockSquare}
                  title="鎖定 1:1 正方形比例"
                >
                  <Maximize2 size={14} />
                  <span>{lockSquare ? '正方形 (1:1)' : '自由長方形'}</span>
                </button>
              )}
            </>
          )}

          {isEditingSelected && (
            <>
              {!isSelectedImage && <div className="sub-divider" />}
              <div className="sub-group" aria-label="選取物件調整">
                <button
                  type="button"
                  className="square-lock-btn"
                  onClick={onCopySelected}
                  title="複製選取物件（可貼到本頁或其他頁）"
                >
                  <Copy size={14} />
                  <span>複製</span>
                </button>
                <button
                  type="button"
                  className="square-lock-btn"
                  onClick={onRotateSelected90}
                  title="順時針旋轉 90°"
                >
                  <RotateCw size={14} />
                  <span>旋轉 90°</span>
                </button>
                {selectedItem.kind === 'arrow' && (
                  <button
                    type="button"
                    className="square-lock-btn"
                    onClick={onFlipSelectedArrow}
                    title="反轉箭頭方向"
                  >
                    <ArrowLeftRight size={14} />
                    <span>反轉方向</span>
                  </button>
                )}
                <button
                  type="button"
                  className="square-lock-btn danger-action"
                  onClick={onDeleteSelected}
                  title="刪除選取物件"
                >
                  <Trash2 size={14} />
                  <span>刪除</span>
                </button>
              </div>
            </>
          )}

          {fileName && <span className="file-badge" title={fileName}>{fileName}</span>}
        </div>
      )}
    </header>
  );
};
