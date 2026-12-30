import type { IconifyIcon } from "@iconify/react/offline";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Sortable from "sortablejs";
import type { Model } from "../../shared/api";
import queryoneIconUrl from "../../shared/assets/icons/queryone.svg";
import deepseekIconUrl from "../../shared/assets/provider-icons/deepseek.svg";
import huoshanIconUrl from "../../shared/assets/provider-icons/huoshan.png";
import kimiIconUrl from "../../shared/assets/provider-icons/kimi.svg";
import minimaxIconUrl from "../../shared/assets/provider-icons/minimax.svg";
import zhipuIconUrl from "../../shared/assets/provider-icons/zhipu.svg";
import { Button } from "../../shared/ui/Button";
import { Card } from "../../shared/ui/Card";
import { Icon } from "../../shared/ui/Icon";
import { chevronDownIcon, chevronRightIcon, claudeIcon, dragIcon, flatColorOrganizationIcon, openAiIcon } from "../../shared/ui/icons";
import { TruncatedButton } from "../../shared/ui/TruncatedButton";
import { CursorModelTestResult, type CursorModelTestState } from "./CursorModelTestResult";
import providerStyles from "../../shared/ui/ProviderCard.module.scss";
import styles from "./CursorSettings.module.scss";

export type CursorModelGrouping = "flat" | "provider" | "type";

export type CursorModelGroup = {
  key: string;
  label: string;
  icon?: IconifyIcon;
  iconSrc?: string;
  models: Model[];
};

type ManagedModel = { id: string; displayName: string; modelId: string };

type CursorModelCardsProps = {
  models: Model[];
  managedGroups: {
    key: string;
    label: string;
    badge: string;
    icon: string;
    actions: ReactNode;
    settings: () => void;
    models: ManagedModel[];
  }[];
  grouping: CursorModelGrouping;
  disabled: boolean;
  testingModelHashes: Set<string>;
  testResults: Map<string, CursorModelTestState>;
  onTest: (model: Model) => void;
  onEdit: (model: Model) => void;
  onDuplicate: (model: Model) => void;
  onDelete: (model: Model) => void;
  onTestManagedModel: (model: ManagedModel) => void;
  onReorder: (modelHashes: string[]) => void;
  onGroupSettings: (group: CursorModelGroup) => void;
  onGroupAddModel: (group: CursorModelGroup) => void;
};

type ModelGridProps = Omit<CursorModelCardsProps, "grouping" | "managedGroups" | "onTestManagedModel"> & {
  sortable: boolean;
};

export function cursorModelGroups(models: Model[], grouping: Exclude<CursorModelGrouping, "flat">): CursorModelGroup[] {
  const groups = new Map<string, CursorModelGroup>();
  for (const model of models) {
    const descriptor = grouping === "provider" ? providerGroup(model) : typeGroup(model);
    const group = groups.get(descriptor.key);
    if (group) {
      group.models.push(model);
    } else {
      groups.set(descriptor.key, { ...descriptor, models: [model] });
    }
  }
  return [...groups.values()];
}

export function CursorModelCards(props: CursorModelCardsProps) {
  const builtins = props.grouping === "flat"
    ? props.models.length > 0 && <ModelGrid {...props} sortable />
    : <>
      {cursorModelGroups(props.models, props.grouping).map((group) => <CollapsibleGroup
        key={group.key}
        label={group.label}
        count={group.models.length}
        icon={group.icon}
        iconSrc={group.iconSrc}
        defaultOpen={false}
        onAddModel={props.grouping === "provider" ? () => props.onGroupAddModel(group) : undefined}
        onSettings={props.grouping === "provider" ? () => props.onGroupSettings(group) : undefined}
      >
        {group.models.map((model) => <ModelListRow
          key={model.model_hash}
          model={model}
          disabled={props.disabled}
          testing={props.testingModelHashes.has(model.model_hash)}
          result={props.testResults.get(model.model_hash)}
          onTest={() => props.onTest(model)}
          onEdit={() => props.onEdit(model)}
          onDuplicate={() => props.onDuplicate(model)}
          onDelete={() => props.onDelete(model)}
        />)}
      </CollapsibleGroup>)}
    </>;
  return <div className={providerStyles.providerList}>
    {builtins}
    {props.managedGroups.map((group) => <CollapsibleGroup
      key={`${props.grouping}:${group.key}`}
      label={group.label}
      count={group.models.length}
      badge={group.badge}
      actions={group.actions}
      iconSrc={group.icon}
      defaultOpen={props.grouping === "flat"}
    >
      {group.models.map((model) => <ManagedModelRow
        key={model.id}
        model={model}
        disabled={props.disabled}
        testing={props.testingModelHashes.has(model.id)}
        result={props.testResults.get(model.id)}
        onTest={() => props.onTestManagedModel(model)}
        onSettings={group.settings}
      />)}
    </CollapsibleGroup>)}
  </div>;
}

function CollapsibleGroup({ label, count, badge, actions, icon, iconSrc, defaultOpen = true, onAddModel, onSettings, children }: {
  label: string;
  icon?: IconifyIcon;
  iconSrc?: string;
  defaultOpen?: boolean;
  onAddModel?: () => void;
  onSettings?: () => void;
  count: number;
  badge?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return <Card className={providerStyles.providerCard}>
    <div className={styles.groupHeader}>
      <button
        type="button"
        className={`${providerStyles.providerMain} ${styles.groupToggle}`}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span className={providerStyles.providerIcon}>
          {icon && <Icon icon={icon} size="1.25em" />}
          {iconSrc && <Icon src={iconSrc} size="1.25em" />}
        </span>
        <span className={providerStyles.providerCopy}>
          <span className={providerStyles.providerTitleRow}>
            <strong>{label}</strong>
            {badge && <span className={providerStyles.officialTag}>{badge}</span>}
          </span>
          <small>{t("{count} 个模型", { count })}</small>
        </span>
      </button>
      {actions}
      {onAddModel && <Button size="small" onClick={onAddModel}>{t("添加模型")}</Button>}
      {onSettings && <Button size="small" onClick={onSettings}>{t("分组设置")}</Button>}
      <button
        type="button"
        className={styles.groupChevron}
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => setOpen((current) => !current)}
      >
        <Icon icon={open ? chevronDownIcon : chevronRightIcon} size="1em" />
      </button>
    </div>
    {open && <div className={styles.modelList}>{children}</div>}
  </Card>;
}

function ModelListRow({ model, disabled, testing, result, onTest, onEdit, onDuplicate, onDelete }: {
  model: Model;
  disabled: boolean;
  testing: boolean;
  result: CursorModelTestState | undefined;
  onTest: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  return <div className={styles.modelRow}>
    <div className={styles.modelRowName}>
      <span className={styles.modelRowNameText}>{model.display_name}</span>
      <span className={styles.modelRowModelId}>{model.model_id}</span>
    </div>
    <CursorModelTestResult compact state={result} testing={testing} />
    <div className={styles.modelCardActions}>
      <TruncatedButton size="small" disabled={disabled && !testing} label={testing ? t("取消测试") : t("测试")} onClick={onTest} />
      <TruncatedButton size="small" disabled={disabled} label={t("编辑")} onClick={onEdit} />
      <TruncatedButton size="small" disabled={disabled} label={t("复制")} onClick={onDuplicate} />
      <TruncatedButton size="small" className={styles.deleteButton} disabled={disabled} label={t("删除")} onClick={onDelete} />
    </div>
  </div>;
}

function ManagedModelRow({ model, disabled, testing, result, onTest, onSettings }: {
  model: ManagedModel;
  disabled: boolean;
  testing: boolean;
  result: CursorModelTestState | undefined;
  onTest: () => void;
  onSettings: () => void;
}) {
  return <div className={styles.modelRow}>
    <div className={styles.modelRowName}>
      <span className={styles.modelRowNameText}>{model.displayName}</span>
      <span className={styles.modelRowModelId}>{model.modelId}</span>
    </div>
    <CursorModelTestResult compact state={result} testing={testing} />
    <div className={styles.modelCardActions}>
      <TruncatedButton size="small" disabled={disabled && !testing} label={testing ? t("取消测试") : t("测试")} onClick={onTest} />
      <TruncatedButton size="small" disabled={disabled} label={t("设置")} onClick={onSettings} />
    </div>
  </div>;
}

function ModelGrid({
  models,
  sortable: sortableEnabled,
  disabled,
  testingModelHashes,
  testResults,
  onTest,
  onEdit,
  onDuplicate,
  onDelete,
  onReorder,
}: ModelGridProps) {
  const grid = useRef<HTMLDivElement>(null);
  const sortable = useRef<Sortable | null>(null);
  const currentModels = useRef(models);
  const reorder = useRef(onReorder);
  currentModels.current = models;
  reorder.current = onReorder;

  useEffect(() => {
    if (!sortableEnabled || !grid.current) return;
    sortable.current = Sortable.create(grid.current, {
      animation: 160,
      dataIdAttr: "data-model-hash",
      draggable: `.${styles.modelCard}`,
      handle: `.${styles.sortHandle}`,
      ghostClass: styles.sortGhost,
      chosenClass: styles.sortChosen,
      dragClass: styles.sortDragging,
      forceFallback: true,
      fallbackOnBody: true,
      fallbackTolerance: 3,
      onEnd: (event) => {
        const oldIndex = event.oldDraggableIndex ?? event.oldIndex;
        const newIndex = event.newDraggableIndex ?? event.newIndex;
        if (typeof oldIndex !== "number"
          || typeof newIndex !== "number"
          || oldIndex === newIndex) {
          sortable.current?.sort(currentModels.current.map((model) => model.model_hash), false);
          return;
        }
        const reordered = currentModels.current.slice();
        const [moved] = reordered.splice(oldIndex, 1);
        if (!moved || newIndex < 0 || newIndex > reordered.length) {
          sortable.current?.sort(currentModels.current.map((model) => model.model_hash), false);
          return;
        }
        reordered.splice(newIndex, 0, moved);
        reorder.current(reordered.map((model) => model.model_hash));
      },
    });
    return () => {
      sortable.current?.destroy();
      sortable.current = null;
    };
  }, [sortableEnabled]);

  useEffect(() => {
    sortable.current?.option("disabled", disabled);
    sortable.current?.sort(models.map((model) => model.model_hash), false);
  }, [disabled, models]);

  return <div ref={grid} className={styles.modelGrid}>
    {models.map((model) => {
      const result = testResults.get(model.model_hash);
      const testing = testingModelHashes.has(model.model_hash);
      return <Card className={styles.modelCard} data-model-hash={model.model_hash} key={model.model_hash}>
        {sortableEnabled && <button type="button" className={styles.sortHandle} disabled={disabled} aria-label={t("拖动排序")} title={t("拖动排序")} onClick={(event) => event.stopPropagation()}>
          <Icon icon={dragIcon} size="1.25em" />
        </button>}
        <div className={styles.modelCardContent}>
          <div className={styles.modelCardTop}>
            <div className={styles.modelCardName}>
              <span className={styles.modelCardNameText}>{model.display_name}</span>
              <span className={styles.modelCardModelId}>{model.model_id}</span>
            </div>
            <span className={styles.modelTypeBadge}>
              <Icon icon={model.type === "anthropic" ? claudeIcon : openAiIcon} />
              {model.type === "anthropic" ? "Anthropic" : "OpenAI"}
            </span>
          </div>
          <div className={styles.modelCardTest}>
            <CursorModelTestResult state={result} testing={testing} />
          </div>
          <div className={styles.modelCardActions}>
            <TruncatedButton size="small" disabled={disabled && !testing} label={testing ? t("取消测试") : t("测试")} onClick={() => onTest(model)} />
            <TruncatedButton size="small" disabled={disabled} label={t("编辑")} onClick={() => onEdit(model)} />
            <TruncatedButton size="small" disabled={disabled} label={t("复制")} onClick={() => onDuplicate(model)} />
            <TruncatedButton size="small" className={styles.deleteButton} disabled={disabled} label={t("删除")} onClick={() => onDelete(model)} />
          </div>
        </div>
      </Card>;
    })}
  </div>;
}

function providerGroup(model: Model) {
  const key = providerDomain(model.base_url);
  const customLabel = model.group_name?.trim();
  const hay = `${key} ${customLabel ?? ""}`.toLowerCase();
  if (hay.includes("queryone")) {
    return { key, label: customLabel || "QueryOne API", iconSrc: queryoneIconUrl };
  }
  if (hay.includes("deepseek")) {
    return { key, label: customLabel || key, iconSrc: deepseekIconUrl };
  }
  if (hay.includes("volces") || hay.includes("volcengine") || hay.includes("火山")) {
    return { key, label: customLabel || key, iconSrc: huoshanIconUrl };
  }
  if (hay.includes("moonshot") || hay.includes("kimi")) {
    return { key, label: customLabel || key, iconSrc: kimiIconUrl };
  }
  if (hay.includes("bigmodel") || hay.includes("zhipu")) {
    return { key, label: customLabel || key, iconSrc: zhipuIconUrl };
  }
  if (hay.includes("minimax")) {
    return { key, label: customLabel || key, iconSrc: minimaxIconUrl };
  }
  if (hay.includes("anthropic")) {
    return { key, label: customLabel || key, icon: claudeIcon };
  }
  if (hay.includes("openai")) {
    return { key, label: customLabel || key, icon: openAiIcon };
  }
  return { key, label: customLabel || key, icon: flatColorOrganizationIcon };
}

function providerDomain(baseUrl: string) {
  const value = baseUrl.trim();
  try {
    return new URL(value).hostname.toLowerCase() || value;
  } catch {
    try {
      return new URL(`https://${value}`).hostname.toLowerCase() || value;
    } catch {
      return value;
    }
  }
}

function typeGroup(model: Model) {
  if (model.type === "anthropic") return { key: "anthropic", label: "Anthropic", icon: claudeIcon };
  if (model.openai_endpoint === "/v1/chat/completions") return { key: "openai-chat", label: "OpenAI Chat", icon: openAiIcon };
  return { key: "openai-responses", label: "OpenAI Responses", icon: openAiIcon };
}
