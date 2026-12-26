export type Command = {
  name: string;
  description: string;
  modsOnly: boolean;
};

export const commands: Command[] = [
  {
    name: 'ping',
    description: 'Check that Orbis is awake',
    modsOnly: false,
  },
  {
    name: 'profile',
    description: 'Share a link to your Orbis profile',
    modsOnly: false,
  },
  {
    name: 'commands',
    description: 'See everything the bot can do',
    modsOnly: false,
  },
];

export function isCommand(name: string) {
  return commands.some((command) => command.name === name);
}

export function typedCommand(text: string) {
  const name = /^!(\w+)/.exec(text.trim())?.[1].toLowerCase();
  return name && isCommand(name) ? name : null;
}
