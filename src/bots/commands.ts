type Command = { name: string; description: string; run: () => string };

export const commands: Command[] = [
  {
    name: 'ping',
    description: 'Check that Orbis is awake',
    run: () => '🏓 Pong!',
  },
];

export function typedCommand(text: string) {
  return /^!(\w+)/.exec(text.trim())?.[1].toLowerCase() ?? null;
}

export function runCommand(name: string) {
  return commands.find((command) => command.name === name)?.run() ?? null;
}
