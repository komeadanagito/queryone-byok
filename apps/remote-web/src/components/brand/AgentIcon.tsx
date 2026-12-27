//! Authentic brand logos for Cursor, Claude Code, Codex, Antigravity, and 20+ model vendors.
import claude from "@lobehub/icons-static-svg/icons/claude-color.svg?no-inline";
import gemini from "@lobehub/icons-static-svg/icons/gemini-color.svg?no-inline";
import google from "@lobehub/icons-static-svg/icons/google-color.svg?no-inline";
import deepseek from "@lobehub/icons-static-svg/icons/deepseek-color.svg?no-inline";
import qwen from "@lobehub/icons-static-svg/icons/qwen-color.svg?no-inline";
import zhipu from "@lobehub/icons-static-svg/icons/zhipu-color.svg?no-inline";
import kimi from "@lobehub/icons-static-svg/icons/kimi-color.svg?no-inline";
import minimax from "@lobehub/icons-static-svg/icons/minimax-color.svg?no-inline";
import doubao from "@lobehub/icons-static-svg/icons/doubao-color.svg?no-inline";
import bytedance from "@lobehub/icons-static-svg/icons/bytedance-color.svg?no-inline";
import hunyuan from "@lobehub/icons-static-svg/icons/hunyuan-color.svg?no-inline";
import wenxin from "@lobehub/icons-static-svg/icons/wenxin-color.svg?no-inline";
import stepfun from "@lobehub/icons-static-svg/icons/stepfun-color.svg?no-inline";
import baichuan from "@lobehub/icons-static-svg/icons/baichuan-color.svg?no-inline";
import yi from "@lobehub/icons-static-svg/icons/yi-color.svg?no-inline";
import xai from "@lobehub/icons-static-svg/icons/xai.svg?no-inline";
import mistral from "@lobehub/icons-static-svg/icons/mistral-color.svg?no-inline";
import meta from "@lobehub/icons-static-svg/icons/meta-color.svg?no-inline";
import microsoft from "@lobehub/icons-static-svg/icons/microsoft-color.svg?no-inline";
import nvidia from "@lobehub/icons-static-svg/icons/nvidia-color.svg?no-inline";
import perplexity from "@lobehub/icons-static-svg/icons/perplexity-color.svg?no-inline";
import openai from "@lobehub/icons-static-svg/icons/openai.svg?no-inline";
import mimo from "@lobehub/icons-static-svg/icons/xiaomimimo.svg?no-inline";
import opencode from "@lobehub/icons-static-svg/icons/opencode.svg?no-inline";
import { BotIcon } from "lucide-react";

import { cn } from "~/lib/utils";

const word = (pattern: string) => new RegExp(`(^|[/_.: -])(?:${pattern})`, "i");

const MODEL_BRANDS: [RegExp, BrandId][] = [
  [word("claude|anthropic"), "claude"],
  [word("gemini"), "gemini"],
  [word("gemma"), "google"],
  [word("deepseek"), "deepseek"],
  [word("qwen|qwq|qvq"), "qwen"],
  [word("glm|chatglm|codegeex|cogview|zhipu"), "zhipu"],
  [word("kimi|moonshot"), "kimi"],
  [word("minimax|abab"), "minimax"],
  [word("doubao"), "doubao"],
  [word("seed"), "bytedance"],
  [word("hunyuan|hy4(?:std|flash)?(?=$|[-_.: ])"), "hunyuan"],
  [word("mimo(?=$|[-_.: ])"), "mimo"],
  [word("ernie|wenxin"), "wenxin"],
  [word("step-"), "stepfun"],
  [word("baichuan"), "baichuan"],
  [word("yi-"), "yi"],
  [word("grok|xai"), "xai"],
  [word("mistral|mixtral|codestral|devstral|magistral|ministral|pixtral"), "mistral"],
  [word("llama"), "meta"],
  [word("phi-"), "microsoft"],
  [word("nemotron|nvidia"), "nvidia"],
  [word("sonar|perplexity"), "perplexity"],
  [word("gpt|chatgpt|codex|openai|o\\d+(?:$|[-_.: ])"), "openai"],
];

const logos = {
  claude,
  gemini,
  google,
  deepseek,
  qwen,
  zhipu,
  kimi,
  minimax,
  doubao,
  bytedance,
  hunyuan,
  wenxin,
  stepfun,
  baichuan,
  yi,
  xai,
  mistral,
  meta,
  microsoft,
  nvidia,
  perplexity,
  openai,
  mimo,
  workbuddy: "./workbuddy.svg",
};

export type BrandId = keyof typeof logos;

export function brandOf(...names: (string | null | undefined)[]): BrandId | null {
  for (const name of names) {
    if (!name) continue;
    const matched = MODEL_BRANDS.find(([pattern]) => pattern.test(name))?.[1];
    if (matched) return matched;
  }
  return names.some((name) => name && /\bworkbuddy\b/i.test(name)) ? "workbuddy" : null;
}

export function BrandLogo({
  brand,
  className,
}: {
  brand: BrandId;
  className?: string;
}) {
  return (
    <img
      src={logos[brand]}
      alt=""
      draggable={false}
      className={cn(
        "size-3.5 shrink-0 object-contain",
        (brand === "openai" || brand === "xai" || brand === "mimo" || brand === "kimi") && "dark:invert",
        className,
      )}
    />
  );
}

export function ModelBrandIcon({
  names,
  fallbackAgent,
  className,
}: {
  names: (string | null | undefined)[];
  fallbackAgent?: string | null;
  className?: string;
}) {
  const brand = brandOf(...names);
  if (brand) return <BrandLogo brand={brand} className={className} />;
  return <AgentIcon agent={fallbackAgent} className={className} />;
}

/** Real official icons for Cursor, Claude Code (CC), Codex, and Antigravity (agy). */
export function AgentIcon({
  agent,
  className,
}: {
  agent?: string | null;
  className?: string;
}) {
  if (agent === "cursor") {
    return (
      <img
        src="./cursor.svg"
        alt="Grok Build"
        draggable={false}
        className={cn("size-4 shrink-0 rounded-[4px] object-contain", className)}
      />
    );
  }
  if (agent === "opencode") {
    return <img src={opencode} alt="OpenCode" draggable={false} className={cn("size-4 shrink-0 dark:invert", className)} />;
  }
  if (agent === "antigravity") {
    return (
      <img
        src="./antigravity.svg"
        alt="Antigravity"
        draggable={false}
        className={cn("size-4 shrink-0 rounded-[4px] object-contain", className)}
      />
    );
  }
  if (agent === "claude_code") {
    return (
      <span
        title="Claude Code"
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center text-[#d97757]",
          className,
        )}
      >
        <BrandLogo brand="claude" className="size-3.5" />
      </span>
    );
  }
  if (agent === "codex") {
    return (
      <span
        title="Codex"
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center text-current",
          className,
        )}
      >
        <BrandLogo brand="openai" className="size-3.5" />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground",
        className,
      )}
    >
      <BotIcon className="size-3.5" />
    </span>
  );
}
