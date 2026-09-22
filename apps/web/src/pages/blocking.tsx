import {
  MAX_BLOCKED_SENDERS_PER_TYPE,
  type Alias,
  type BlockingSettings,
  normalizeBlockedSenderAddress,
  normalizeBlockedSenderDomain,
  normalizeSubjectPattern,
  validateBlockedSenderAddress,
  validateBlockedSenderDomain,
  validateSubjectPattern,
} from "@maskly/shared";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, query } from "../api.js";
import { Badge, ErrorNotice, IconButton, Loading } from "../components.js";

type Scope = "all" | "unregistered" | "alias";
type RuleType = "subject" | "sender-address" | "sender-domain";
type Rule = { type: RuleType; pattern: string };
type AliasPage = { items: Alias[]; page: number; totalPages: number };

const RULE_TYPES: Array<{ value: RuleType; label: string; placeholder: string }> = [
  { value: "subject", label: "Subject", placeholder: "newsletter" },
  { value: "sender-address", label: "Sender address", placeholder: "sender@example.com" },
  { value: "sender-domain", label: "Sender domain", placeholder: "mail.example.com" },
];

const RULE_LABELS: Record<RuleType, string> = {
  subject: "Subject",
  "sender-address": "Sender address",
  "sender-domain": "Sender domain",
};

const SCOPE_LABELS: Record<Scope, string> = {
  all: "All mail",
  unregistered: "Unregistered",
  alias: "Per alias",
};

export function BlockingPage() {
  const queryClient = useQueryClient();
  const blockingQuery = useQuery({
    queryKey: ["blocking"],
    queryFn: ({ signal }) => api<BlockingSettings>("/blocking", { signal }),
  });
  const [aliasQuery, setAliasQuery] = useState("");
  const aliasesQuery = useInfiniteQuery({
    queryKey: ["aliases", "active", aliasQuery],
    queryFn: ({ pageParam, signal }) =>
      api<AliasPage>(
        `/aliases${query({ status: "active", limit: 100, page: pageParam, q: aliasQuery })}`,
        { signal },
      ),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined,
  });
  const [scope, setScope] = useState<Scope>("all");
  const [selectedAliasId, setSelectedAliasId] = useState<string | null>(null);
  const aliasListRef = useRef<HTMLDivElement | null>(null);
  const [aliasDrafts, setAliasDrafts] = useState<Record<string, string[]>>({});
  const [ruleType, setRuleType] = useState<RuleType>("subject");
  const [pattern, setPattern] = useState("");
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const addingRule = useRef(false);

  const settings = blockingQuery.data;
  const loadError = blockingQuery.error ?? aliasesQuery.error;
  const aliasItems = aliasesQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const sortedAliasItems = [...aliasItems]
    .filter((alias) => alias.status === "active")
    .sort(
      (left, right) =>
        (aliasDrafts[right.id] ?? right.blockedSubjectPatterns).length -
        (aliasDrafts[left.id] ?? left.blockedSubjectPatterns).length,
    );
  const selectedAlias =
    sortedAliasItems.find((alias) => alias.id === selectedAliasId) ?? sortedAliasItems[0] ?? null;
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual manages measured DOM state.
  const aliasesVirtualizer = useVirtualizer({
    count: aliasesQuery.hasNextPage ? sortedAliasItems.length + 1 : sortedAliasItems.length,
    getScrollElement: () => aliasListRef.current,
    estimateSize: () => 54,
    getItemKey: (index) => sortedAliasItems[index]?.id ?? `loading-${index}`,
    overscan: 8,
  });
  const virtualAliases = aliasesVirtualizer.getVirtualItems();
  useEffect(() => {
    const lastItem = virtualAliases.at(-1);
    if (
      !lastItem ||
      aliasesQuery.error ||
      !aliasesQuery.hasNextPage ||
      aliasesQuery.isFetchingNextPage ||
      sortedAliasItems.length === 0 ||
      lastItem.index < sortedAliasItems.length - 4
    ) {
      return;
    }
    void aliasesQuery.fetchNextPage();
  }, [aliasesQuery, sortedAliasItems.length, virtualAliases]);
  const aliasCount = sortedAliasItems.reduce(
    (total, alias) => total + (aliasDrafts[alias.id] ?? alias.blockedSubjectPatterns).length,
    0,
  );
  if (!settings) {
    return (
      <section className="page">
        <Loading />
        {loadError ? <ErrorNotice error={loadError} /> : null}
      </section>
    );
  }
  const currentSettings = settings;
  const allCount =
    currentSettings.blockedSenderAddresses.length +
    currentSettings.blockedSenderDomains.length +
    currentSettings.allBlockedSubjectPatterns.length;
  const currentRules = getCurrentRules(scope, currentSettings, selectedAlias, aliasDrafts);

  async function addRule(event: FormEvent) {
    event.preventDefault();
    const value = pattern.trim();
    if (!value || busy || addingRule.current) return;
    addingRule.current = true;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      if (scope === "alias") {
        if (!selectedAlias) throw new Error("Select an alias first.");
        const next = await addValue(
          aliasDrafts[selectedAlias.id] ?? selectedAlias.blockedSubjectPatterns,
          value,
          normalizeSubjectPattern,
          validateSubjectPattern,
        );
        setAliasDrafts((current) => ({ ...current, [selectedAlias.id]: next }));
        await saveAliasRule(selectedAlias, next);
      } else {
        const nextSettings: BlockingSettings =
          scope === "unregistered"
            ? {
                ...currentSettings,
                blockedSubjectPatterns: await addValue(
                  currentSettings.blockedSubjectPatterns,
                  value,
                  normalizeSubjectPattern,
                  validateSubjectPattern,
                ),
              }
            : ruleType === "subject"
              ? {
                  ...currentSettings,
                  allBlockedSubjectPatterns: await addValue(
                    currentSettings.allBlockedSubjectPatterns,
                    value,
                    normalizeSubjectPattern,
                    validateSubjectPattern,
                  ),
                }
              : ruleType === "sender-address"
                ? {
                    ...currentSettings,
                    blockedSenderAddresses: await addValue(
                      currentSettings.blockedSenderAddresses,
                      value,
                      normalizeBlockedSenderAddress,
                      validateBlockedSenderAddress,
                    ),
                  }
                : {
                    ...currentSettings,
                    blockedSenderDomains: await addValue(
                      currentSettings.blockedSenderDomains,
                      value,
                      normalizeBlockedSenderDomain,
                      validateBlockedSenderDomain,
                    ),
                  };
        queryClient.setQueryData(["blocking"], nextSettings);
        await saveBlockingSettings(nextSettings);
      }
      setPattern("");
      setSaved(true);
    } catch (valueError) {
      setError(valueError);
    } finally {
      addingRule.current = false;
      setBusy(false);
    }
  }

  async function removeRule(rule: Rule) {
    if (busy || addingRule.current) return;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      if (scope === "alias") {
        if (!selectedAlias) throw new Error("Select an alias first.");
        const next = (aliasDrafts[selectedAlias.id] ?? selectedAlias.blockedSubjectPatterns).filter(
          (value) => value !== rule.pattern,
        );
        setAliasDrafts((current) => ({ ...current, [selectedAlias.id]: next }));
        await saveAliasRule(selectedAlias, next);
      } else {
        const field:
          | "blockedSubjectPatterns"
          | "allBlockedSubjectPatterns"
          | "blockedSenderAddresses"
          | "blockedSenderDomains" =
          scope === "unregistered"
            ? "blockedSubjectPatterns"
            : rule.type === "subject"
              ? "allBlockedSubjectPatterns"
              : rule.type === "sender-address"
                ? "blockedSenderAddresses"
                : "blockedSenderDomains";
        const nextSettings: BlockingSettings = {
          ...currentSettings,
          [field]: currentSettings[field].filter((value: string) => value !== rule.pattern),
        };
        queryClient.setQueryData(["blocking"], nextSettings);
        await saveBlockingSettings(nextSettings);
      }
      setSaved(true);
    } catch (valueError) {
      setError(valueError);
    } finally {
      setBusy(false);
    }
  }

  async function saveAliasRule(alias: Alias, patterns: string[]) {
    const updated = await api<Alias>(`/aliases/${alias.id}`, {
      method: "PATCH",
      body: JSON.stringify({ blockedSubjectPatterns: patterns }),
    });
    await queryClient.invalidateQueries({ queryKey: ["aliases"] });
    setAliasDrafts((current) => ({ ...current, [updated.id]: updated.blockedSubjectPatterns }));
  }

  async function saveBlockingSettings(nextSettings: BlockingSettings) {
    await api("/blocking", {
      method: "PATCH",
      body: JSON.stringify(nextSettings),
    });
    try {
      await queryClient.invalidateQueries({ queryKey: ["blocking"] }, { throwOnError: true });
    } catch {
      throw new Error("Blocking settings were saved, but could not be refreshed.");
    }
  }

  const globalRuleCount =
    currentSettings.blockedSenderAddresses.length +
    currentSettings.blockedSenderDomains.length +
    currentSettings.allBlockedSubjectPatterns.length;
  let description = "Reject matching mail only for the selected alias.";
  if (scope === "all")
    description = "Reject matching mail for every alias and every unregistered recipient.";
  else if (scope === "unregistered")
    description = "Reject matching mail only when the recipient has no registered alias.";

  return (
    <section className="page virtual-list-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Inbound filtering</p>
          <h1>Blocking</h1>
        </div>
      </header>
      {loadError ? <ErrorNotice error={loadError} /> : null}
      <section className="blocking-shell">
        <div className="blocking-intro">
          <div>
            <h2>Apply scope</h2>
            <p>Global rules are inherited by every message. Narrower scopes add more blocks.</p>
          </div>
          <ShieldCheck size={22} aria-hidden="true" />
        </div>
        <div className="segmented blocking-scope-tabs" role="tablist" aria-label="Blocking scope">
          {(Object.keys(SCOPE_LABELS) as Scope[]).map((value) => (
            <button
              type="button"
              role="tab"
              aria-selected={scope === value}
              className={scope === value ? "active" : ""}
              key={value}
              onClick={() => {
                setScope(value);
                setPattern("");
                setSaved(false);
                setError(undefined);
              }}
            >
              <span>{SCOPE_LABELS[value]}</span>
              <small>
                {value === "all"
                  ? allCount
                  : value === "unregistered"
                    ? settings.blockedSubjectPatterns.length
                    : aliasCount}
              </small>
            </button>
          ))}
        </div>
        {scope === "alias" ? (
          <div className="blocking-alias-layout">
            <aside className="blocking-alias-picker" aria-label="Aliases">
              <label htmlFor="blocking-alias-search">Choose an alias</label>
              <input
                id="blocking-alias-search"
                type="search"
                value={aliasQuery}
                onChange={(event) => setAliasQuery(event.target.value)}
                placeholder="Search aliases"
              />
              <div
                className="blocking-alias-list"
                role="listbox"
                aria-label="Alias list"
                ref={aliasListRef}
              >
                <div
                  className="blocking-alias-list-inner"
                  style={{ height: `${aliasesVirtualizer.getTotalSize()}px` }}
                >
                  {virtualAliases.map((virtualRow) => {
                    if (virtualRow.index >= sortedAliasItems.length) {
                      return (
                        <div
                          key={virtualRow.key}
                          className="blocking-alias-load-row"
                          data-index={virtualRow.index}
                          ref={aliasesVirtualizer.measureElement}
                          style={{ transform: `translateY(${virtualRow.start}px)` }}
                        >
                          {aliasesQuery.isFetchingNextPage ? "Loading more…" : ""}
                        </div>
                      );
                    }
                    const alias = sortedAliasItems[virtualRow.index]!;
                    return (
                      <button
                        key={virtualRow.key}
                        type="button"
                        role="option"
                        aria-selected={selectedAlias?.id === alias.id}
                        className={selectedAlias?.id === alias.id ? "selected" : ""}
                        data-index={virtualRow.index}
                        style={{ transform: `translateY(${virtualRow.start}px)` }}
                        ref={aliasesVirtualizer.measureElement}
                        onClick={() => {
                          setSelectedAliasId(alias.id);
                          setSaved(false);
                        }}
                      >
                        <strong>{alias.fullAddress}</strong>
                        <small>
                          {(aliasDrafts[alias.id] ?? alias.blockedSubjectPatterns).length} subject
                          rules
                        </small>
                      </button>
                    );
                  })}
                </div>
              </div>
              {aliasesQuery.error && aliasesQuery.data ? (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void aliasesQuery.fetchNextPage()}
                >
                  Retry loading more
                </button>
              ) : null}
            </aside>
            <RulePane
              title={selectedAlias?.fullAddress ?? "No alias selected"}
              description={description}
              rules={currentRules}
              ruleType="subject"
              pattern={pattern}
              allowedTypes={["subject"]}
              onRuleTypeChange={setRuleType}
              onPatternChange={setPattern}
              onAdd={addRule}
              onRemove={removeRule}
              busy={busy}
              effectiveRuleCount={globalRuleCount + currentRules.length}
            />
          </div>
        ) : (
          <RulePane
            title={SCOPE_LABELS[scope]}
            description={description}
            rules={currentRules}
            ruleType={scope === "all" ? ruleType : "subject"}
            pattern={pattern}
            allowedTypes={scope === "all" ? RULE_TYPES.map((type) => type.value) : ["subject"]}
            onRuleTypeChange={setRuleType}
            onPatternChange={setPattern}
            onAdd={addRule}
            onRemove={removeRule}
            busy={busy}
            {...(scope === "unregistered"
              ? { effectiveRuleCount: globalRuleCount + currentRules.length }
              : {})}
          />
        )}
        {error || saved ? (
          <div className="settings-save">
            {error ? <ErrorNotice error={error} /> : null}
            {saved ? (
              <output className="notice notice-success">
                <Check size={18} /> Blocking settings saved.
              </output>
            ) : null}
          </div>
        ) : null}
      </section>
      <p className="muted">{globalRuleCount} global rules apply before narrower scope rules.</p>
    </section>
  );
}

function getCurrentRules(
  scope: Scope,
  settings: BlockingSettings,
  alias: Alias | null,
  drafts: Record<string, string[]>,
): Rule[] {
  if (scope === "all") return rulesFromSettings(settings);
  if (scope === "unregistered") return subjectRules(settings.blockedSubjectPatterns);
  return alias ? subjectRules(drafts[alias.id] ?? alias.blockedSubjectPatterns) : [];
}

function RulePane({
  title,
  description,
  rules,
  ruleType,
  pattern,
  allowedTypes,
  onRuleTypeChange,
  onPatternChange,
  onAdd,
  onRemove,
  busy,
  effectiveRuleCount,
}: {
  title: string;
  description: string;
  rules: Rule[];
  ruleType: RuleType;
  pattern: string;
  allowedTypes: RuleType[];
  onRuleTypeChange: (value: RuleType) => void;
  onPatternChange: (value: string) => void;
  onAdd: (event: FormEvent) => void;
  onRemove: (rule: Rule) => void;
  busy: boolean;
  effectiveRuleCount?: number;
}) {
  const selectedType = RULE_TYPES.find((type) => type.value === ruleType) ?? RULE_TYPES[0]!;
  return (
    <div className="blocking-rule-pane">
      <div className="blocking-rule-heading">
        <div>
          <p className="eyebrow">Current scope</p>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        <Badge tone={rules.length ? "danger" : "neutral"}>{rules.length} rules</Badge>
      </div>
      <form
        className={`blocking-add-rule${allowedTypes.length === 1 ? " single" : ""}`}
        onSubmit={onAdd}
      >
        {allowedTypes.length > 1 ? (
          <label>
            <span>Rule type</span>
            <select
              aria-label="Rule type"
              value={ruleType}
              onChange={(event) => onRuleTypeChange(event.target.value as RuleType)}
            >
              {RULE_TYPES.filter((type) => allowedTypes.includes(type.value)).map((type) => (
                <option value={type.value} key={type.value}>
                  {type.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          <span>{allowedTypes.length > 1 ? "Pattern" : selectedType.label}</span>
          <input
            aria-label="Pattern"
            value={pattern}
            onChange={(event) => onPatternChange(event.target.value)}
            placeholder={selectedType.placeholder}
          />
        </label>
        <button type="submit" className="button primary" disabled={busy}>
          <Plus size={17} />
          Add block
        </button>
      </form>
      <div className="blocking-rule-list">
        {rules.length ? (
          rules.map((rule) => (
            <div className="blocking-rule-row" key={`${rule.type}:${rule.pattern}`}>
              <Badge tone="neutral">{RULE_LABELS[rule.type]}</Badge>
              <strong>{rule.pattern}</strong>
              <IconButton
                label={`Remove ${rule.pattern}`}
                disabled={busy}
                onClick={() => onRemove(rule)}
              >
                <Trash2 size={16} />
              </IconButton>
            </div>
          ))
        ) : (
          <div className="blocking-empty">No rules in this scope.</div>
        )}
      </div>
      {effectiveRuleCount === undefined ? null : (
        <div className="blocking-inheritance">
          <strong>Effective blocks</strong>
          <span>{effectiveRuleCount} rules including global rules</span>
        </div>
      )}
    </div>
  );
}

function rulesFromSettings(settings: BlockingSettings): Rule[] {
  return [
    ...settings.blockedSenderAddresses.map((pattern): Rule => ({
      type: "sender-address",
      pattern,
    })),
    ...settings.blockedSenderDomains.map((pattern): Rule => ({ type: "sender-domain", pattern })),
    ...settings.allBlockedSubjectPatterns.map((pattern): Rule => ({ type: "subject", pattern })),
  ];
}

function subjectRules(patterns: string[]): Rule[] {
  return patterns.map((pattern): Rule => ({ type: "subject", pattern }));
}

async function addValue(
  values: string[],
  value: string,
  normalize: (value: string) => string,
  validate: (value: string) => string | null | Promise<string | null>,
): Promise<string[]> {
  const normalized = normalize(value);
  if (!normalized) return values;
  if (values.some((item) => normalize(item) === normalized)) return values;
  const validationError = await validate(normalized);
  if (validationError) throw new Error(validationError);
  if (values.length >= MAX_BLOCKED_SENDERS_PER_TYPE) {
    throw new Error(`At most ${MAX_BLOCKED_SENDERS_PER_TYPE} blocking rules are allowed.`);
  }
  return [...values, normalized].sort();
}
