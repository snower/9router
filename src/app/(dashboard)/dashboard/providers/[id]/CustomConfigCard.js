"use client";

import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import { Card, Badge, Toggle } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";
import { translate } from "@/i18n/runtime";

// Mirrors the server-side gate in /api/providers/[id]/overrides — client check is UX only
const BLOCKED_HEADERS = ["host", "content-length", "content-type", "connection", "transfer-encoding", "authorization", "cookie"];
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;

// Providers exposing the system prompt neutralization opt-out. Tencent's content
// filter is why codebuddy-cn rewrites agent system prompts in the first place.
const NEUTRALIZATION_PROVIDERS = new Set(["codebuddy-cn"]);

export default function CustomConfigCard({ providerId }) {
  const notify = useNotificationStore();
  const [expanded, setExpanded] = useState(false);
  const [rows, setRows] = useState([{ name: "", value: "" }]);
  const [builtin, setBuiltin] = useState({});
  const [hasOverride, setHasOverride] = useState(false);
  const [saving, setSaving] = useState(false);
  const [neutralizationEnabled, setNeutralizationEnabled] = useState(true);
  const [neutralizationSaving, setNeutralizationSaving] = useState(false);
  const showNeutralization = NEUTRALIZATION_PROVIDERS.has(providerId);

  useEffect(() => {
    if (!showNeutralization) return undefined;
    let cancelled = false;
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const map = data.providerSystemPromptNeutralization || {};
        // A missing entry means enabled; only an explicit false disables it.
        setNeutralizationEnabled(map[providerId] !== false);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [providerId, showNeutralization]);

  const saveNeutralization = useCallback(async (enabled) => {
    setNeutralizationEnabled(enabled);
    setNeutralizationSaving(true);
    // Send only this provider's entry; the repo merges it into the stored map
    // inside its transaction, so concurrent toggles cannot clobber each other.
    try {
      const saveRes = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerSystemPromptNeutralization: { [providerId]: enabled } }),
      });
      if (!saveRes.ok) {
        const err = await saveRes.json().catch(() => ({}));
        notify.error(err.error || "Failed to save");
        setNeutralizationEnabled(!enabled);
        return;
      }
      notify.success(translate("Saved"));
    } catch {
      setNeutralizationEnabled(!enabled);
      notify.error(translate("Failed to save"));
    } finally {
      setNeutralizationSaving(false);
    }
  }, [providerId, notify]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/providers/${providerId}/overrides`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        // Effective set = registry built-ins with user overrides layered on top
        const builtinHeaders = data.builtinHeaders || {};
        const effective = { ...builtinHeaders, ...(data.headers || {}) };
        const headerRows = Object.entries(effective).map(([name, value]) => ({ name, value }));
        setBuiltin(builtinHeaders);
        setRows(headerRows.length ? headerRows : [{ name: "", value: "" }]);
        setHasOverride(Object.keys(data.headers || {}).length > 0);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [providerId]);

  const setRow = (i, field, value) => {
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, [field]: value } : r)));
  };

  const save = useCallback(async () => {
    // Diff-on-save: only rows differing from the registry default become overrides,
    // so a code-side registry bump still wins for everything the user left alone.
    const headers = {};
    for (const r of rows.filter((r) => r.name.trim())) {
      const name = r.name.trim();
      if (!HEADER_NAME_RE.test(name)) {
        notify.error(`Invalid header name: ${name}`);
        return;
      }
      if (BLOCKED_HEADERS.includes(name.toLowerCase())) {
        notify.error(`Header ${name} cannot be overridden`);
        return;
      }
      if (name in headers) {
        notify.error(`Duplicate header name: ${name}`);
        return;
      }
      if (r.value !== builtin[name]) headers[name] = r.value;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/providers/${providerId}/overrides`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ headers }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        notify.error(err.error || "Failed to save");
        return;
      }
      setHasOverride(Object.keys(headers).length > 0);
      notify.success("Custom headers saved");
    } finally {
      setSaving(false);
    }
  }, [rows, builtin, providerId, notify]);

  const resetToBuiltin = () => {
    setRows(Object.entries(builtin).map(([name, value]) => ({ name, value })));
  };

  // Only render when there is something to customize: registry headers or existing overrides
  const showHeaders = Object.keys(builtin).length > 0 || hasOverride;
  if (!showHeaders && !showNeutralization) return null;

  const neutralizationToggle = showNeutralization ? (
    <div className="flex flex-col gap-2">
      <Toggle
        checked={neutralizationEnabled}
        disabled={neutralizationSaving}
        onChange={saveNeutralization}
        label={translate("系统提示词兼容处理")}
      />
      <p className="text-xs text-text-muted">
        {translate(
          "Keeps your original wording but lowers its priority: system prompts over 2000 characters, or containing agent markers (e.g. \"You are Claude Code\"), are demoted to a user message (content and metadata preserved) and a neutral system prompt is injected in their place, so CodeBuddy CN is less likely to refuse the request. This is a compatibility workaround only — it does not disable or change upstream moderation, and upstream may still refuse the demoted prompt. Disabling it sends your original system prompt as-is, which may be refused upstream."
        )}
      </p>
    </div>
  ) : null;

  return (
    <Card padding="xs">
      {showNeutralization && (
        <div className="flex items-center gap-2 pb-3">
          <span className="material-symbols-outlined text-primary text-[20px]">translate</span>
          <span className="text-sm font-semibold">{translate("System Prompt Compatibility")}</span>
          {!neutralizationEnabled && (
            <Badge variant="warning" size="sm">{translate("Disabled")}</Badge>
          )}
        </div>
      )}
      {neutralizationToggle}
      {showNeutralization && showHeaders && <div className="mt-3 border-t border-border pt-3" />}
      {!showHeaders ? null : (
      <>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between text-left"
      >
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-primary text-[20px]">tune</span>
          <span className="text-sm font-semibold">Custom Headers</span>
          {hasOverride && (
            <Badge variant="success" size="sm">Active</Badge>
          )}
        </div>
        <span className="material-symbols-outlined text-text-muted">
          {expanded ? "expand_less" : "expand_more"}
        </span>
      </button>

      {expanded && (
        <div className="mt-3 border-t border-border pt-3">
          <div className="flex flex-col gap-2">
            {rows.map((row, i) => {
              const overridden = row.name.trim() in builtin && row.value !== builtin[row.name.trim()];
              return (
                <div key={i} className="flex items-center gap-2">
                  <input
                    value={row.name}
                    onChange={(e) => setRow(i, "name", e.target.value)}
                    placeholder="Header-Name"
                    spellCheck={false}
                    className="w-44 rounded-md border border-border bg-background px-2 py-1.5 text-sm focus:border-brand-500 focus:outline-none"
                  />
                  <input
                    value={row.value}
                    onChange={(e) => setRow(i, "value", e.target.value)}
                    placeholder="Value"
                    spellCheck={false}
                    title={overridden ? "Overridden" : row.name.trim() in builtin ? "Registry default" : ""}
                    className={`min-w-0 flex-1 rounded-md border bg-background px-2 py-1.5 text-sm focus:border-brand-500 focus:outline-none ${
                      overridden ? "border-amber-400/60" : "border-border"
                    }`}
                  />
                  <button
                    type="button"
                    title="Remove header"
                    onClick={() => setRows((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : [{ name: "", value: "" }]))}
                    className="shrink-0 text-text-muted hover:text-red-500"
                  >
                    <span className="material-symbols-outlined text-[18px]">delete</span>
                  </button>
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setRows((prev) => [...prev, { name: "", value: "" }])}
              className="flex items-center gap-1 text-xs text-primary hover:underline"
            >
              <span className="material-symbols-outlined text-[16px]">add</span>
              Add header
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={resetToBuiltin}
                className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-black/[0.03] dark:hover:bg-white/[0.03] disabled:opacity-50"
              >
                Reset
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={save}
                className="rounded-full bg-[#e56a4a] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#c24a2f] disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </Card>
  );
}

CustomConfigCard.propTypes = {
  providerId: PropTypes.string.isRequired,
};
