import { type ReactNode, useState } from "react";
import { useSessions } from "@/data/project";
import { runJob } from "@/dock/ask";
import { Button } from "@/kit";
import { Sparkles } from "@/kit/icons";

/**
 * Starts a section's job with the task its `section.json` gives it. Busy (and not clickable)
 * while the session starts and while an agent is still working on that job.
 */
export function JobButton({
  section,
  job,
  title,
  children,
  variant = "iris",
  size,
}: {
  section: string;
  job: string;
  title: string;
  children: ReactNode;
  variant?: "iris" | "primary" | "default";
  size?: "sm";
}) {
  const [starting, setStarting] = useState(false);
  const working = (useSessions() ?? []).some(
    (s) =>
      !s.removed &&
      s.section === section &&
      s.job === job &&
      (s.status === "running" || s.status === "checking"),
  );
  return (
    <Button
      variant={variant}
      size={size}
      icon={Sparkles}
      loading={starting || working}
      onClick={() => {
        setStarting(true);
        void runJob({ section, job, title, task: "" }).finally(() => setStarting(false));
      }}
    >
      {children}
    </Button>
  );
}
