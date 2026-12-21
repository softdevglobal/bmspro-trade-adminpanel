import Image from "next/image";
import type { AGENT_VOICES } from "@/lib/ai/agent-identity";

type Voice = (typeof AGENT_VOICES)[number];

export function AgentVoiceAvatar({ voice, className = "h-11 w-11" }: { voice: Voice; className?: string }) {
  return <Image
    src={`/agent-avatars/${voice.label.toLowerCase()}.png`}
    alt=""
    width={56}
    height={56}
    className={`${className} shrink-0 rounded-full object-cover`}
  />;
}
