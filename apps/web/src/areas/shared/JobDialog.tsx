/** An agent job a button starts in Ask Mosim (`runJob`, `askMosim`): draw it, set up live ops, etc. */
export interface Job {
  section: string;
  job: string;
  title: string;
  /** What the job is about, shown and sent as the task. */
  task: string;
  targets?: string[];
  attachments?: string[];
  checklist?: string[];
  /** Let the user add words before compiling (Ask about this, Interview me). */
  ask?: string;
  /** The item the session is about (an art request id); the daemon follows its status. */
  item?: string;
  card?: string;
  /** The release task it makes something for from this tab (an `[art]` checklist item). */
  forTask?: string;
  /** A media job (`image`, `video`, `sound`): the agent Settings · Agent picks for it runs it. */
  media?: string;
}
