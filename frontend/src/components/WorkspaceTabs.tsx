import type { KeyboardEvent } from 'react';

const labels = { map: 'Map', run: 'Run', view: 'View', edit: 'Edit', results: 'Results' };
export type Tool = keyof typeof labels;

interface Props {
  active: Tool;
  editing: boolean;
  onChange: (tool: Tool) => void;
}

export function WorkspaceTabs({ active, editing, onChange }: Props) {
  const tools: Tool[] = ['map', 'run', 'view', 'edit'];
  if (editing) tools.push('results');

  function navigate(event: KeyboardEvent) {
    const index = tools.indexOf(active);
    const positions: Record<string, number> = {
      ArrowRight: (index + 1) % tools.length,
      ArrowLeft: (index + tools.length - 1) % tools.length,
      Home: 0,
      End: tools.length - 1,
    };
    const position = positions[event.key];
    if (position === undefined) return;
    const next = tools[position]!;
    event.preventDefault();
    onChange(next);
    document.getElementById('tool-' + next)?.focus();
  }

  return (
    <div role="tablist" aria-label="Workspace" className="tools" onKeyDown={navigate}>
      {tools.map(tool => (
        <button key={tool} type="button" role="tab" id={'tool-' + tool}
          aria-controls={'pane-' + tool} aria-selected={active === tool}
          tabIndex={active === tool ? 0 : -1} onClick={() => onChange(tool)}>
          {!editing && tool === 'edit' ? 'Inspect' : labels[tool]}
        </button>
      ))}
    </div>
  );
}
