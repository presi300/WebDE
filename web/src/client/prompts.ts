// Questions the library asks the user (an app is open in another session,
// or on the machine's own desktop). The shell shows them its own way
// (setPrompts); until then, the browser's plain dialogs.

export interface Choice { value: string; label: string; primary?: boolean; danger?: boolean }

export interface Prompts {
  /** Pick one of several actions: its value, or null when dismissed. */
  choose(title: string, message: string, choices: Choice[]): Promise<string | null>;
}

let prompts: Prompts = {
  async choose(title, message, choices) {
    for (const c of choices) {
      if (window.confirm(`${title}\n\n${message}\n\n${c.label}?`)) return c.value;
    }
    return null;
  },
};

export function setPrompts(p: Prompts) {
  prompts = p;
}

export function choose(title: string, message: string, choices: Choice[]): Promise<string | null> {
  return prompts.choose(title, message, choices);
}
