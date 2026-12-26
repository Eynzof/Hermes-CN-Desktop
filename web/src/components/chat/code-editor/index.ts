export { CodeEditor, type CodeEditorApi, type CodeEditorProps } from "./code-editor";
export {
  extractCleanSelectionText,
  extractTextFromFragment,
  handleEditorCopyEvent,
  serializePlainCopyHtml,
} from "./copy-selection";
export {
  canEditClassification,
  classifyFilePreview,
  containsBinaryControlBytes,
  LARGE_FILE_DISPLAY_MAX_CHARS,
  LARGE_FILE_READONLY_BYTES,
  type FilePreviewClassification,
} from "./file-guard";
export {
  __resetLanguageCacheForTests,
  editorLanguageLabel,
  loadEditorLanguage,
  resolveEditorLanguage,
  resolveEditorLanguageMeta,
  type EditorLanguageMeta,
  type EditorLanguageSpec,
} from "./languages";
export { dominantLineEnding, keepLineEndings, type LineEndingStyle } from "./line-endings";
export { ALL_EDITOR_THEMES, createEditorTheme, isDarkThemeVariant, TOKEN_HIGHLIGHT_STYLE } from "./theme";
export {
  classifyWrapCategory,
  defaultWrapForFile,
  readWrapPreference,
  WRAP_PREF_UI_KEY,
  writeWrapPreference,
  type WrapCategory,
  type WrapPreferenceMap,
} from "./wrap-preference";
