import { useRef, useEffect, useState, useCallback } from "react";
import { Send, Square, Paperclip, X, FileText } from "lucide-react";
import {
  ACCEPT_ATTRIBUTE,
  IMAGE_TYPES,
  MAX_TOTAL_BYTES,
  attachProblem,
  attachmentKind,
  fileToText,
  toAttachedImage,
  unsupportedNotice,
} from "../lib/attachments";
import { useCommandPalette } from "../hooks/useCommandPalette";
import { useMentionAutocomplete } from "../hooks/useMentionAutocomplete";
import styles from "./InputArea.module.css";

export default function InputArea({
  onSend,
  isStreaming,
  onStop,
  compact,
  placeholder,
  prefill,
  onPrefillApplied,
  autoScrollEnabled,
  onToggleAutoScroll,
  focusNonce,
  autoFocus = false,
  codebase = false,
  projectRoots = [],
}) {
  const [input, setInput] = useState("");
  const [attachedImages, setAttachedImages] = useState([]);
  // Text-like files, read in the renderer and stored on the message as
  // `{name, content}` — the extracted text is the only copy, since the picker
  // never yields a path.
  const [attachedFiles, setAttachedFiles] = useState([]);
  const [attachNotice, setAttachNotice] = useState("");

  const fileInputRef = useRef(null);
  const textareaRef = useRef(null);

  // `@`-mention autocomplete: it follows the textarea's own caret and restores
  // it after a pick, so it needs the ref, not just the value.
  const mentions = useMentionAutocomplete({
    input,
    codebase,
    projectRoots,
    textareaRef,
    setInput,
  });

  // The notice is transient; anything longer-lived belongs in the transcript.
  useEffect(() => {
    if (!attachNotice) return;
    const timer = setTimeout(() => setAttachNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [attachNotice]);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height =
        Math.min(textareaRef.current.scrollHeight, 160) + "px";
    }
  }, [input]);

  useEffect(() => {
    if (!prefill) return;
    setInput(prefill);
    onPrefillApplied?.();
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.selectionStart = prefill.length;
        textareaRef.current.selectionEnd = prefill.length;
      }
    });
  }, [prefill]);

  // Focus the textarea when the parent bumps focusNonce (e.g. on a new
  // main chat). The main pane skips the initial mount so it doesn't steal
  // focus on app boot; side chats pass autoFocus so their input focuses on
  // mount (a side chat's InputArea only mounts when the tab is created —
  // exactly when focus is wanted — and bumpFocus runs in addSideChat
  // *before* mount, so the skip-initial guard would otherwise swallow it).
  const hasSeenFocusBump = useRef(false);
  useEffect(() => {
    if (!textareaRef.current) return;
    if (!autoFocus && !hasSeenFocusBump.current) {
      hasSeenFocusBump.current = true;
      return;
    }
    hasSeenFocusBump.current = true;
    textareaRef.current.focus();
  }, [focusNonce, autoFocus]);


  const doSend = useCallback(
    (overrideText) => {
      const text = (overrideText ?? input).trim();
      if (!text && attachedImages.length === 0 && attachedFiles.length === 0)
        return;
      if (isStreaming) return;
      onSend(
        text,
        attachedImages.map((img) => img.base64),
        attachedFiles.map((f) => ({ name: f.name, content: f.content })),
      );
      setInput("");
      setAttachedImages([]);
      setAttachedFiles([]);
      setAttachNotice("");
      mentions.reset();
    },
    [input, attachedImages, attachedFiles, isStreaming, onSend, mentions.reset],
  );

  // Slash-command palette (see hooks/useCommandPalette). It steps aside while a
  // reply is streaming, so Enter stops meaning "send" only when it is open.
  const palette = useCommandPalette({
    input,
    isStreaming,
    setInput,
    send: doSend,
  });

  const handleKeyDown = (e) => {
    // Each popup owns its keys only while it has something to act on: with no
    // `@` match, Enter still sends (codex #12643).
    if (mentions.handleKeyDown(e)) return;
    if (palette.handleKeyDown(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      doSend();
    }
  };

  const handleFileAttach = async (e) => {
    const picked = Array.from(e.target.files);
    const problems = [];
    const images = [];
    const texts = [];
    // `content.length` is what is actually sent, so it is what the cap counts.
    let total = attachedFiles.reduce((n, f) => n + f.content.length, 0);

    for (const file of picked) {
      const problem = attachProblem(file);
      if (problem) {
        problems.push(problem);
        continue;
      }
      if (attachmentKind(file) === "image") {
        images.push(file);
        continue;
      }
      if (total + file.size > MAX_TOTAL_BYTES) {
        problems.push(
          `Can't attach ${file.name}: attachments are capped at ${MAX_TOTAL_BYTES / 1000} KB per message.`,
        );
        continue;
      }
      total += file.size;
      texts.push(file);
    }

    const convertedImages = await Promise.all(
      images.map((f) => toAttachedImage(f)),
    );
    const readText = await Promise.all(
      texts.map(async (f) => {
        try {
          return { name: f.name, content: await fileToText(f) };
        } catch {
          // One unreadable file must not discard the rest of the pick.
          problems.push(`Can't read ${f.name}.`);
          return null;
        }
      }),
    ).then((rows) => rows.filter(Boolean));

    setAttachedImages((prev) => [...prev, ...convertedImages]);
    setAttachedFiles((prev) => [...prev, ...readText]);
    setAttachNotice(
      problems.length > 0
        ? problems[0] +
            (problems.length > 1 ? ` (+${problems.length - 1} more)` : "")
        : "",
    );
    e.target.value = "";
  };

  const handlePaste = useCallback(async (e) => {
    const items = Array.from(e.clipboardData?.items || []).filter((i) =>
      i.type.startsWith("image/"),
    );
    // A plain text paste has no image items and must fall through untouched.
    // Text files are picked from the dialog, never pasted: intercepting
    // `text/plain` would swallow ordinary copying.
    if (items.length === 0) return;
    e.preventDefault();

    const accepted = items.filter((i) => IMAGE_TYPES.includes(i.type));
    const rejected = items.filter((i) => !IMAGE_TYPES.includes(i.type));

    const converted = await Promise.all(
      accepted.map((item) => toAttachedImage(item.getAsFile(), "pasted-image.png")),
    );
    setAttachedImages((prev) => [...prev, ...converted]);
    setAttachNotice(rejected.length > 0 ? unsupportedNotice(null) : "");
  }, []);

  const removeImage = (index) => {
    setAttachedImages((prev) => prev.filter((_, i) => i !== index));
  };

  const removeFile = (index) => {
    setAttachedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  // A text file counts as content on its own now that it is stored with the
  // message: the bubble shows the chip, so a file-only turn is legible.
  const hasContent =
    input.trim() || attachedImages.length > 0 || attachedFiles.length > 0;

  return (
    <div
      className={`${styles.wrapper} ${compact ? styles.wrapperCompact : ""}`}
    >
      {/* @-mention autocomplete, above the input row */}
      {mentions.open && (
        <div
          className={`${styles.mentionList} ${compact ? styles.mentionListCompact : ""}`}
        >
          {mentions.matches.map((file, i) => (
            <button
              key={file}
              // Keep focus in the textarea — a focus shift on mousedown is what
              // makes a pick feel like it stole the caret.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => mentions.pick(file)}
              onMouseEnter={() => mentions.setActiveIndex(i)}
              className={`${styles.mentionItem} ${i === mentions.activeIndex ? styles.mentionItemActive : ""}`}
            >
              {file}
            </button>
          ))}
        </div>
      )}

      {/* Image previews */}
      {attachedImages.length > 0 && (
        <div className={styles.imagePreviews}>
          {attachedImages.map((img, i) => (
            <div key={i} className={styles.imagePreviewItem}>
              <img
                src={img.preview}
                alt={img.name}
                className={styles.imagePreviewImg}
              />
              <button
                onClick={() => removeImage(i)}
                className={styles.imageRemoveBtn}
              >
                <X size={8} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Attached text files */}
      {attachedFiles.length > 0 && (
        <div className={styles.fileChips}>
          {attachedFiles.map((file, i) => (
            <div key={`${file.name}-${i}`} className={styles.fileChip}>
              <FileText size={11} />
              <span className={styles.fileChipName}>{file.name}</span>
              <button
                onClick={() => removeFile(i)}
                className={styles.fileChipRemove}
                title={`Remove ${file.name}`}
              >
                <X size={8} />
              </button>
            </div>
          ))}
        </div>
      )}

      {attachNotice && (
        <div className={styles.attachNotice} role="alert">
          {attachNotice}
        </div>
      )}

      <div className={styles.inputRow}>
        {palette.open && (
          <div className={styles.cmdPalette}>
            {palette.matches.map((c, i) => (
              <button
                key={c.name}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => doSend(c.name)}
                onMouseEnter={() => palette.setActiveIndex(i)}
                className={`${styles.cmdItem} ${i === palette.activeIndex ? styles.cmdItemActive : ""}`}
              >
                <span className={styles.cmdName}>{c.name}</span>
                <span className={styles.cmdDesc}>{c.description}</span>
              </button>
            ))}
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPT_ATTRIBUTE}
          multiple
          style={{ display: "none" }}
          onChange={handleFileAttach}
        />
        <button
          onClick={() => fileInputRef.current?.click()}
          className={styles.attachBtn}
          title="Attach image or text file"
        >
          <Paperclip size={14} />
        </button>

        <textarea
          ref={textareaRef}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            mentions.sync(e.target.value, e.target.selectionStart);
          }}
          onClick={mentions.resync}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={placeholder}
          rows={1}
          className={`${styles.textarea} ${compact ? styles.textareaCompact : ""}`}
        />

        {onToggleAutoScroll && (
          <button
            onClick={onToggleAutoScroll}
            className={`${styles.scrollBtn} ${autoScrollEnabled ? styles.scrollBtnActive : ""}`}
            title={
              autoScrollEnabled
                ? "Auto-scroll on — click to disable"
                : "Auto-scroll off — click to enable"
            }
          >
            <svg
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="12" y1="5" x2="12" y2="19" />
              <polyline points="19 12 12 19 5 12" />
            </svg>
          </button>
        )}
        {isStreaming ? (
          <button onClick={onStop} className={styles.actionBtn} title="Stop">
            <Square size={11} fill="var(--send-icon)" />
          </button>
        ) : (
          <button
            onClick={() => doSend()}
            disabled={!hasContent}
            className={`${styles.sendBtn} ${hasContent ? styles.sendBtnActive : styles.sendBtnDisabled}`}
            title="Send (Enter)"
          >
            <Send size={11} />
          </button>
        )}
      </div>

      <div className={styles.hint}>
        {codebase ? "@ to reference a file · " : ""}
        Enter to send · Shift+Enter for newline · / for commands
      </div>
    </div>
  );
}
