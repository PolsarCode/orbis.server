import { Command } from './commands';

export type ListedCommand = Command & { twitch: boolean; discord: boolean };

export type DiscordMessage = {
  content?: string;
  embeds?: object[];
  components?: object[];
};

const PAGE_SIZE = 5;
const ACCENT = 0xc4432d;
const ACTION_ROW = 1;
const BUTTON = 2;
const SECONDARY = 2;
const PAGE_BUTTON = /^commands:(\d{1,4})$/;

export function requestedPage(buttonId: string) {
  const page = PAGE_BUTTON.exec(buttonId)?.[1];
  return page ? Number(page) : null;
}

function availability({ twitch, discord, modsOnly }: ListedCommand) {
  const places = [twitch && 'Twitch', discord && 'Discord'].filter(Boolean);
  return `${places.join(' and ')} · ${modsOnly ? 'Mods only' : 'Everyone'}`;
}

export function commandCard(
  list: ListedCommand[],
  requested: number,
  url?: string,
): DiscordMessage {
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const page = Math.min(Math.max(requested, 1), pages);
  const button = (label: string, target: number) => ({
    type: BUTTON,
    style: SECONDARY,
    label,
    custom_id: `commands:${target}`,
    disabled: target < 1 || target > pages,
  });
  const hint = 'Type ! before a command. On Discord, / works too.';

  return {
    embeds: [
      {
        title: 'Commands',
        color: ACCENT,
        ...(url && { url }),
        fields: list
          .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
          .map((command) => ({
            name: `!${command.name}`,
            value: `${command.description}\n*${availability(command)}*`,
          })),
        footer: {
          text: pages > 1 ? `Page ${page} of ${pages} · ${hint}` : hint,
        },
      },
    ],
    components:
      pages > 1
        ? [
            {
              type: ACTION_ROW,
              components: [
                button('Previous', page - 1),
                button('Next', page + 1),
              ],
            },
          ]
        : [],
  };
}
