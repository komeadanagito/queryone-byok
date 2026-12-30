//! Chooses the local IDE completion provider without sharing the desktop's model configuration.
import { useEffect, useMemo, useState, type RefObject } from "react";
import { useI18n } from "../../i18n/store";
import { useAppStore } from "../../shared/store/appStore";
import { Modal } from "../../shared/ui/Modal";
import { ModelSelect, type ModelSelectOption } from "../../shared/ui/ModelSelect";
import { providerIcon } from "../../shared/ui/icons";
import { modelLogo } from "../../shared/utils/brandIcons";
import { modelProviderName } from "../../shared/utils/modelProvider";
import { pluginModelOptions } from "../../shared/utils/pluginModelOptions";

type Choice = {
  model: string;
  complete: boolean;
  resolve: (model: string | null) => void;
  signal: AbortSignal;
};

export function CompletionModel({ frame }: { frame: RefObject<HTMLIFrameElement | null> }) {
  const [choice, setChoice] = useState<Choice>();
  const [id, select] = useState("");
  const { models, plugins } = useAppStore();
  const { locale } = useI18n();
  const options = useMemo<ModelSelectOption[]>(
    () => [
      ...models
        .filter((model) => !model.model_hash.startsWith("acp-"))
        .map((model) => ({
          value: model.model_hash,
          label: model.display_name || model.model_id,
          group: modelProviderName(model),
          iconMask: modelLogo(model),
          icon: providerIcon,
        })),
      ...pluginModelOptions(plugins, locale),
    ],
    [models, plugins, locale],
  );

  useEffect(() => {
    const host = frame.current;
    if (!host) return;
    let active: Choice | undefined;
    const receive = (event: Event) => {
      if (
        event.target !== host ||
        host.contentDocument?.location.pathname !== "/__byok-api__/api/remote/agent/index.html"
      )
        return;
      const request = (event as CustomEvent<Choice>).detail;
      if (!request?.signal || request.signal.aborted || typeof request.resolve !== "function") return;
      event.preventDefault();
      active?.resolve(null);
      const owner = host.contentDocument;
      const pending: Choice = {
        ...request,
        resolve(model) {
          if (active !== pending) return;
          release();
          if (!request.signal.aborted && host.contentDocument === owner) request.resolve(model);
        },
      };
      const release = () => {
        request.signal.removeEventListener("abort", release);
        if (active === pending) {
          active = undefined;
          setChoice(undefined);
        }
      };
      active = pending;
      request.signal.addEventListener("abort", release, { once: true });
      select(request.model);
      setChoice(pending);
    };
    const cancel = () => active?.resolve(null);
    host.addEventListener("ide-completion-model", receive);
    host.addEventListener("load", cancel);
    return () => {
      host.removeEventListener("ide-completion-model", receive);
      host.removeEventListener("load", cancel);
      cancel();
    };
  }, [frame]);

  if (!choice) return null;
  return (
    <Modal
      compact
      open
      title={t("AI 行内补全")}
      onClose={() => choice.resolve(null)}
      onSubmit={options.length ? () => choice.resolve(id) : undefined}
      submitDisabled={!options.some((option) => option.value === id)}
      submitLabel={choice.complete ? t("选择并补全") : t("保存")}
    >
      {options.length ? (
        <>
          <p>
            {t(
              "仅在主动请求补全时，将当前文件的相对路径和光标附近的代码发给所选模型，可能产生费用。选择仅用于当前项目。",
            )}
          </p>
          <ModelSelect mode="single" label={t("补全模型")} options={options} value={id} onChange={select} />
        </>
      ) : (
        <p>{t("请先在模型配置中添加可用于补全的文本模型。")}</p>
      )}
    </Modal>
  );
}
