export const PLUGIN_CSS = `
.pa-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  height: 100%;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit);
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.5;
  position: relative;
}

.pa-topbar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 12px clamp(16px, 2.8vw, 32px);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
}

.pa-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pa-brand-muted {
  color: var(--dsw-alias-label-secondary);
  font-size: 0.92em;
  white-space: nowrap;
}

.pa-brand-sep {
  color: var(--dsw-alias-label-caption);
}

.pa-brand-title {
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
}

.pa-segmented {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
}

.pa-seg-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 0.88em;
  font-weight: 500;
  padding: 4px 12px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

@media (hover: hover) {
  .pa-seg-btn:hover {
    color: var(--dsw-alias-label-primary);
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.pa-seg-btn:focus-visible,
.pa-btn:focus-visible,
.pa-chip-btn:focus-visible,
.pa-subtab:focus-visible,
.pa-tree-item:focus-visible,
.pa-loc-chip:focus-visible,
.pa-ws-trigger:focus-visible,
.pa-ws-opt:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}

.pa-seg-btn[aria-pressed="true"],
.pa-seg-btn[aria-selected="true"] {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l3);
  font-weight: 600;
}

.pa-subtabs {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  padding: 0 clamp(16px, 2.8vw, 32px);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
}

.pa-subtab {
  appearance: none;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 0.92em;
  font-weight: 500;
  padding: 10px 12px 9px;
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: color 120ms ease, border-color 120ms ease;
}

@media (hover: hover) {
  .pa-subtab:hover {
    color: var(--dsw-alias-label-primary);
  }
}

.pa-subtab[aria-selected="true"] {
  color: var(--dsw-alias-state-business-primary);
  border-bottom-color: var(--dsw-alias-state-business-primary);
  font-weight: 600;
}

.pa-subtab-count {
  font-size: 0.84em;
  color: var(--dsw-alias-label-caption);
  font-weight: 500;
}

.pa-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 18px clamp(16px, 2.8vw, 32px) 40px;
  box-sizing: border-box;
}

.pa-container {
  width: 100%;
  max-width: 1220px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.pa-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 9px 14px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  color: var(--dsw-alias-label-secondary);
  font-size: 0.88em;
}

.pa-notice-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.pa-page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.pa-title {
  margin: 0;
  font-size: 1.42em;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
}

.pa-subtitle {
  margin: 4px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 0.92em;
}

.pa-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.pa-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-button-elevated-fill);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 0.9em;
  font-weight: 500;
  padding: 6px 14px;
  border-radius: 8px;
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: background-color 120ms ease, border-color 120ms ease;
}

@media (hover: hover) {
  .pa-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.pa-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.pa-btn-primary {
  background: var(--dsw-alias-button-info-fill);
  border-color: var(--dsw-alias-button-info-fill);
  color: var(--dsw-alias-label-on-color);
  font-weight: 600;
}

@media (hover: hover) {
  .pa-btn-primary:hover:not(:disabled) {
    background: var(--dsw-alias-button-info-hover);
    border-color: var(--dsw-alias-button-info-hover);
  }
}

.pa-btn-sm {
  padding: 4px 10px;
  font-size: 0.84em;
  border-radius: 6px;
}

.pa-btn-danger {
  color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-secondary);
}

.pa-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--dsw-alias-label-secondary);
}

.pa-scope-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pa-scope-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 9px 14px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
}

.pa-scope-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.pa-scope-label {
  font-size: 0.86em;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}

.pa-chip-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 0.86em;
  padding: 4px 11px;
  border-radius: 999px;
  corner-shape: round;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

@media (hover: hover) {
  .pa-chip-btn:hover {
    color: var(--dsw-alias-label-primary);
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.pa-chip-btn[aria-pressed="true"] {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-state-business-primary);
  font-weight: 600;
}

.pa-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 12px;
}

.pa-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  box-sizing: border-box;
  min-width: 0;
}

.pa-kpi-label {
  font-size: 0.86em;
  color: var(--dsw-alias-label-secondary);
}

.pa-kpi-value {
  font-size: 1.7em;
  font-weight: 700;
  line-height: 1.15;
  color: var(--dsw-alias-label-primary);
}

.pa-kpi-note {
  font-size: 0.84em;
  color: var(--dsw-alias-label-tertiary);
}

.pa-kpi-note-success {
  color: var(--dsw-alias-state-success-primary);
}

.pa-kpi-note-warn {
  color: var(--dsw-alias-state-warn-label);
}

.pa-split {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(270px, 1fr);
  gap: 14px;
  align-items: start;
}

@media (max-width: 880px) {
  .pa-split {
    grid-template-columns: 1fr;
  }
}

.pa-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pa-card-title {
  margin: 0;
  font-size: 1.02em;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.pa-card-meta {
  font-size: 0.84em;
  color: var(--dsw-alias-label-caption);
}

/* Candidate diff paths are primary evidence: use the readable secondary label
   token instead of the low-emphasis caption grey (host caption fails AA on white). */
.pa-rsi-diff {
  color: var(--dsw-alias-label-secondary);
}

.pa-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 0.8em;
  font-weight: 600;
  white-space: nowrap;
}

.pa-badge-business {
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-state-business-primary);
}

.pa-badge-success {
  background: var(--dsw-alias-state-success-tertiary);
  color: var(--dsw-alias-state-success-primary);
}

.pa-badge-warn {
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
}

.pa-badge-error {
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
}

.pa-badge-neutral {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}

.pa-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.pa-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9em;
}

.pa-table th,
.pa-table td {
  text-align: left;
  padding: 9px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  vertical-align: middle;
}

.pa-table th {
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
  font-size: 0.86em;
  white-space: nowrap;
}

.pa-table tbody tr:last-child td {
  border-bottom: none;
}

.pa-row-clickable {
  cursor: pointer;
  transition: background-color 120ms ease;
}

@media (hover: hover) {
  .pa-row-clickable:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.pa-kv-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

.pa-kv-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 7px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  font-size: 0.9em;
}

.pa-kv-row:last-child {
  padding-bottom: 0;
  border-bottom: none;
}

.pa-kv-key {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  flex: none;
}

.pa-kv-val {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  text-align: right;
  word-break: break-word;
}

.pa-chart-svg {
  width: 100%;
  height: 190px;
  display: block;
}

.pa-chart-grid {
  stroke: var(--dsw-alias-border-l2);
  stroke-width: 1;
}

.pa-chart-line {
  fill: none;
  stroke: var(--dsw-alias-state-business-primary);
  stroke-width: 2.2;
}

.pa-chart-area {
  fill: var(--dsw-alias-state-business-tertiary);
  opacity: 0.45;
}

.pa-chart-dot {
  fill: var(--dsw-alias-bg-base);
  stroke: var(--dsw-alias-state-business-primary);
  stroke-width: 2.2;
  cursor: pointer;
}

.pa-chart-label {
  fill: var(--dsw-alias-label-caption);
  font-size: 11px;
}

.pa-bar-row {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr) 48px;
  align-items: center;
  gap: 10px;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 0.88em;
  cursor: pointer;
  width: 100%;
  text-align: left;
}

@media (hover: hover) {
  .pa-bar-row:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.pa-bar-row[aria-pressed="true"] {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-state-business-tertiary);
}

.pa-bar-track {
  height: 10px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-interactive-bg-hover);
  overflow: hidden;
}

.pa-bar-fill-success {
  height: 100%;
  background: var(--dsw-alias-state-success-primary);
}

.pa-bar-fill-error {
  height: 100%;
  background: var(--dsw-alias-state-error-primary);
}

.pa-bar-fill-warn {
  height: 100%;
  background: var(--dsw-alias-state-warn-primary);
}

.pa-bar-fill-business {
  height: 100%;
  background: var(--dsw-alias-state-business-primary);
}

.pa-input,
.pa-select,
.pa-textarea {
  font: inherit;
  font-size: 0.9em;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: 8px;
  padding: 6px 10px;
  box-sizing: border-box;
}

.pa-textarea {
  width: 100%;
  min-height: 76px;
  resize: vertical;
}

.pa-form-grid {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pa-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.pa-field-label {
  font-size: 0.86em;
  font-weight: 600;
  color: var(--dsw-alias-label-secondary);
}

.pa-key-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pa-key-row .pa-input {
  flex: 1;
  min-width: 0;
}

.pa-model-advanced {
  padding-top: 4px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}

.pa-model-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 12px;
}

.pa-model-card {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-card-fill);
  min-width: 0;
}

.pa-model-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.pa-model-title {
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.pa-model-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 0.88em;
}

.pa-model-endpoint {
  min-width: 0;
  overflow-wrap: anywhere;
}

.pa-model-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 2px;
}

.pa-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 900;
  background: var(--dsw-alias-bg-mask-1);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  box-sizing: border-box;
}

.pa-modal {
  width: 100%;
  max-width: 720px;
  max-height: 86vh;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
}

.pa-modal-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}

.pa-modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.pa-modal-foot {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
}

.pa-toast {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 950;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-toast-bg, var(--dsw-alias-hovercard-bg));
  color: var(--dsw-alias-toast-label, var(--dsw-alias-hovercard-label-primary));
  font-size: 0.88em;
  max-width: 420px;
}

.pa-mono {
  font-family: var(--ds-font-family-code, var(--dsw-font-family-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace));
}

.pa-nowrap {
  white-space: nowrap;
}

/* ── R02 Paper Workspace Three-Pane Workbench ────────────────────────────── */

.pa-wb-root {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.pa-wb-upper {
  flex: 1;
  min-height: 140px;
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  overflow: hidden;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}

.pa-wb-upper-hidden {
  display: none;
}

@media (max-width: 900px) {
  .pa-wb-upper {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(140px, 1fr) minmax(140px, 1fr);
    overflow-y: auto;
  }
}

.pa-wb-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
}

.pa-wb-pane + .pa-wb-pane {
  border-left: 1px solid var(--dsw-alias-border-l2);
}

@media (max-width: 900px) {
  .pa-wb-pane + .pa-wb-pane {
    border-left: none;
    border-top: 1px solid var(--dsw-alias-border-l2);
  }
}

.pa-wb-pane-head {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  font-size: 0.88em;
}

.pa-wb-pane-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.pa-wb-source-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 176px minmax(0, 1fr);
  overflow: hidden;
}

@media (max-width: 640px) {
  .pa-wb-source-body {
    grid-template-columns: 136px minmax(0, 1fr);
  }
}

.pa-tree {
  border-right: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  overflow-y: auto;
  padding: 8px 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
}

.pa-tree-head {
  font-size: 0.78em;
  font-weight: 600;
  color: var(--dsw-alias-label-caption);
  padding: 2px 8px 6px;
}

.pa-tree-item {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 0.84em;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  text-align: left;
  width: 100%;
  box-sizing: border-box;
}

@media (hover: hover) {
  .pa-tree-item:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}

.pa-tree-item[aria-current="true"] {
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-state-business-primary);
  font-weight: 600;
}

.pa-tree-dir {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.pa-tree-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pa-latex-scroll {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 8px 0;
  background: var(--dsw-alias-bg-base);
}

.pa-latex-line {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 1px 12px;
  cursor: pointer;
  border-left: 2px solid transparent;
  transition: background-color 100ms ease;
}

@media (hover: hover) {
  .pa-latex-line:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.pa-latex-line-active {
  background: var(--dsw-alias-state-business-tertiary);
  border-left-color: var(--dsw-alias-state-business-primary);
}

.pa-ln {
  flex: none;
  width: 28px;
  text-align: right;
  user-select: none;
  color: var(--dsw-alias-label-caption);
  font-size: 0.84em;
}

.pa-code-text {
  flex: 1;
  min-width: 0;
  font-size: 0.88em;
  white-space: pre;
  color: var(--dsw-alias-label-primary);
}

.pa-code-wrap {
  white-space: pre-wrap;
  word-break: break-word;
}

.pa-tok-cmd {
  color: var(--dsw-alias-state-business-primary);
  font-weight: 500;
}

.pa-tok-math {
  color: var(--dsw-alias-state-done-primary);
}

.pa-line-hint {
  flex: none;
  font-size: 0.76em;
  color: var(--dsw-alias-state-business-primary);
  white-space: nowrap;
}

.pa-render-banner {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 14px;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  font-size: 0.82em;
}

.pa-render-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 18px;
  background: var(--dsw-alias-card-fill);
  display: flex;
  justify-content: center;
  align-items: flex-start;
}

.pa-paper-sheet {
  width: 100%;
  max-width: 580px;
  padding: 28px 32px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.pa-paper-sheet-80 {
  max-width: 470px;
  font-size: 0.92em;
}

.pa-paper-title {
  margin: 0;
  text-align: center;
  font-size: 1.28em;
  font-weight: 700;
}

.pa-paper-meta {
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  font-size: 0.88em;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pa-paper-sec {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}

@media (hover: hover) {
  .pa-paper-sec:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.pa-paper-sec-active {
  background: var(--dsw-alias-state-business-tertiary);
  border-color: var(--dsw-alias-state-business-primary);
}

.pa-paper-sec h3 {
  margin: 0 0 6px;
  font-size: 1.02em;
  font-weight: 700;
}

.pa-paper-sec p {
  margin: 0;
  text-indent: 1.6em;
  font-size: 0.92em;
}

.pa-paper-sec ul {
  margin: 0;
  padding-left: 20px;
  font-size: 0.92em;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pa-paper-foot {
  text-align: center;
  color: var(--dsw-alias-label-caption);
  font-size: 0.8em;
  padding-top: 8px;
  border-top: 1px dashed var(--dsw-alias-border-l2);
}

.pa-resizer {
  flex: none;
  height: 6px;
  cursor: row-resize;
  background: var(--dsw-alias-card-fill);
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  display: flex;
  align-items: center;
  justify-content: center;
}

.pa-resizer-bar {
  width: 40px;
  height: 3px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-border-l4);
}

.pa-chat-pane {
  flex: none;
  display: flex;
  flex-direction: column;
  min-height: 150px;
  max-height: calc(100% - 160px);
  background: var(--dsw-alias-bg-base);
  overflow: hidden;
}

.pa-chat-pane-full {
  flex: 1;
  min-height: 0;
  max-height: none;
}

.pa-chat-toolbar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  font-size: 0.85em;
}

.pa-chat-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pa-msg {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  word-break: break-word;
}

.pa-msg-active {
  background: var(--dsw-alias-state-business-tertiary);
  border-color: var(--dsw-alias-state-business-primary);
}

.pa-msg-avatar {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.76em;
  font-weight: 700;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}

.pa-msg-avatar-ai {
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-state-business-primary);
}

.pa-msg-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 0.9em;
}

.pa-msg-locs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.pa-loc-chip {
  appearance: none;
  border: 1px solid var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  font-size: 0.82em;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 6px;
  cursor: pointer;
}

.pa-composer-wrap {
  flex: none;
  padding: 8px 14px 12px;
  border-top: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
}

.pa-composer-box {
  border: 1px solid var(--dsw-alias-border-l3);
  border-radius: 12px;
  background: var(--dsw-alias-card-fill);
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pa-composer-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  position: relative;
}

.pa-ws-trigger {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 0.86em;
  padding: 4px 10px;
  border-radius: 8px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: min(360px, 100%);
  min-width: 0;
}

.pa-ws-trigger:disabled {
  opacity: 0.7;
  cursor: default;
}

.pa-ws-title {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pa-ws-path {
  color: var(--dsw-alias-label-caption);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.9em;
}

.pa-ws-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  z-index: 600;
  width: min(360px, 88vw);
  max-height: 280px;
  overflow-y: auto;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pa-ws-opt {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 0.86em;
  padding: 7px 9px;
  border-radius: 7px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  text-align: left;
}

@media (hover: hover) {
  .pa-ws-opt:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.pa-ws-opt[aria-selected="true"] {
  background: var(--dsw-alias-state-business-tertiary);
  border-color: var(--dsw-alias-state-business-primary);
}

.pa-composer-placeholder {
  color: var(--dsw-alias-label-caption);
  font-size: 0.9em;
  padding: 2px 2px;
}

.pa-composer-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 0.84em;
  color: var(--dsw-alias-label-secondary);
}

.pa-evidence-pre {
  margin: 8px 0 0;
  padding: 8px 10px;
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-card-fill);
  font-family: var(--ds-font-family-code, var(--dsw-font-family-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace));
  font-size: 0.86em;
  color: var(--dsw-alias-label-primary);
}
`
