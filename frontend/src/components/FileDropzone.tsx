import { FileSpreadsheet, Upload, X } from "lucide-react";
import { useId, useRef, useState, type DragEvent } from "react";

interface Props {
  label: string;
  accept: string;
  file: File | null;
  disabled?: boolean;
  onSelect: (file: File | null) => void;
}

const MAX_BYTES_LABEL = "20 MB / 50,000 rows";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * US-1803: Accessible drag-and-drop file dropzone replacing the bare native file input inside
 * import modals. Displays selected filename, file size vs. the 20 MB / 50,000 rows limit, and a
 * Clear button so rejected files can be replaced cleanly.
 */
export function FileDropzone({ label, accept, file, disabled = false, onSelect }: Props) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const pick = (next: File | null) => {
    if (disabled) return;
    onSelect(next);
    if (!next && inputRef.current) inputRef.current.value = "";
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    const dropped = e.dataTransfer.files?.[0] ?? null;
    if (dropped) pick(dropped);
  };

  return (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      <div
        className={`file-dropzone${dragging ? " is-dragging" : ""}${file ? " has-file" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <input
          id={inputId}
          ref={inputRef}
          className="file-dropzone__input"
          data-no-dirty=""
          type="file"
          accept={accept}
          disabled={disabled}
          onChange={(e) => pick(e.target.files?.[0] ?? null)}
        />
        {file ? (
          <div className="file-dropzone__selected">
            <FileSpreadsheet aria-hidden size={20} />
            <div className="file-dropzone__meta">
              <strong>{file.name}</strong>
              <span className="muted">
                {formatBytes(file.size)} (limit: {MAX_BYTES_LABEL})
              </span>
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={disabled}
              onClick={() => pick(null)}
            >
              <X aria-hidden size={16} />
              Clear
            </button>
          </div>
        ) : (
          <div className="file-dropzone__prompt">
            <Upload aria-hidden size={20} />
            <span>
              Drag and drop an <strong>.xlsx</strong> or <strong>.csv</strong> file here, or{" "}
              <button
                type="button"
                className="file-dropzone__browse"
                disabled={disabled}
                onClick={() => inputRef.current?.click()}
              >
                browse
              </button>
            </span>
            <span className="muted">Up to {MAX_BYTES_LABEL}</span>
          </div>
        )}
      </div>
    </div>
  );
}
