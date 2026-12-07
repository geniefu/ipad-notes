import React from 'react';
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

const TOOL_BUTTONS: { id: ToolType; label: string; icon: React.ReactNode }[] = [
  { id: 'select', label: '選取', icon: <MousePointer2 size={18} /> },
  { id: 'pen', label: '原子筆', icon: <Pen size={18} /> },
  { id: 'highlighter', label: '螢光筆', icon: <Highlighter size={18} /> },
  { id: 'line', label: '直線', icon: <Minus size={18} style={{ transform: 'rotate(-45deg)' }} /> },
  { id: 'arrow', label: '箭頭', icon: <ArrowUpRight size={18} /> },
  { id: 'rect', label: '方框', icon: <Square size={18} /> },
  { id: 'snip', label: '截圖', icon: <Scissors size={18} /> },
  { id: 'laser', label: '鐳射筆', icon: <Sparkles size={18} /> },
  { id: 'eraser', label: '橡皮擦', icon: <Eraser size={18} /> },
  { id: 'pan', label: '移動', icon: <Hand size={18} /> },
];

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
    return (
      <div className="toolbar-collapsed-pill">
        <button type="button" className="icon-btn" onClick={onToggleCollapsed} title="展開工具列">
          <ChevronDown size={18} />
          <span className="pill-label">展開工具</span>
        </button>
      </div>
    );
  }

  return (
    <header className="toolbar-shell">
      <div className="toolbar-main-row">
        <div className="toolbar-main">
        {/* File actions */}
        <div className="toolbar-group">
          <button type="button" className="tool-btn" onClick={onOpenFile} title="開啟 PDF、圖片或 .pdfnote 可編輯檔">
            <FolderOpen size={18} />
            <span className="btn-text">開啟</span>
          </button>
          <button
            type="button"
            className="tool-btn save-btn"
            disabled={!hasDocument || isSaving}
            onClick={onSavePdf}
            title="合併筆記並匯出標準 PDF（適合分享或列印）"
          >
            <Download size={18} />
            <span className="btn-text">{isSaving ? '匯出中…' : '存檔 PDF'}</span>
          </button>
          {hasDocument && (
            <button
              type="button"
              className="tool-btn project-save-btn"
              disabled={isSaving}
              onClick={onSaveProject}
              title="儲存可重新編輯的 .pdfnote 專案檔（日後匯入可繼續修改所有物件）"
            >
              <Save size={17} />
              <span className="btn-text">存可編輯檔</span>
            </button>
          )}
          {hasDocument && (
            <button
              type="button"
              className="tool-btn danger-hover"
              onClick={onCloseFile}
              title="關閉目前 PDF 檔案"
              aria-label="關閉檔案"
            >
              <X size={18} />
              <span className="btn-text">關閉</span>
            </button>
          )}
        </div>

        {hasDocument && (
          <>
            <div className="toolbar-divider" />

            {/* Drawing tools */}
            <div className="toolbar-group tool-scroll">
              {TOOL_BUTTONS.map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  className={`tool-btn ${tool === btn.id ? 'active' : ''}`}
                  onClick={() => onSelectTool(btn.id)}
                  title={btn.label}
                  aria-pressed={tool === btn.id}
                >
                  {btn.icon}
                  <span className="btn-text">{btn.label}</span>
                </button>
              ))}
            </div>

            <div className="toolbar-divider" />

            {/* Undo / Redo / Clear / Zoom / Palm rejection */}
            <div className="toolbar-group">
              {hasClipboard && (
                <button
                  type="button"
                  className="tool-btn active-green"
                  onClick={onPasteClipboard}
                  title="貼上已截取的圖片或複製的物件（Cmd/Ctrl + V）"
                >
                  <ClipboardPaste size={17} />
                  <span className="btn-text">貼上</span>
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
              <button
                type="button"
                className="icon-btn danger-hover"
                onClick={onClearPage}
                title="清除本頁筆記"
                aria-label="清除本頁筆記"
              >
                <Trash2 size={18} />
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
