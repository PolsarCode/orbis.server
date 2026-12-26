import { commandCard, requestedPage } from './command-card';

const list = (count: number) =>
  Array.from({ length: count }, (_, n) => ({
    name: `c${n + 1}`,
    description: 'Does things',
    modsOnly: false,
    twitch: true,
    discord: true,
  }));

type Card = {
  embeds: { fields: { name: string; value: string }[]; footer: object }[];
  components: {
    components: { label: string; custom_id: string; disabled: boolean }[];
  }[];
};
const card = (count: number, page: number) =>
  commandCard(list(count), page) as Card;
const buttons = ({ components }: Card) =>
  components[0].components.map(({ label, custom_id: id, disabled }) => [
    label,
    id,
    disabled,
  ]);

describe('commandCard', () => {
  it('says where each command works and who can use it', () => {
    const [ping] = list(1);
    const { embeds } = commandCard(
      [
        ping,
        { ...ping, discord: false },
        { ...ping, twitch: false, modsOnly: true },
      ],
      1,
    ) as Card;
    expect(embeds[0].fields.map(({ value }) => value.split('\n')[1])).toEqual([
      '*Twitch and Discord · Everyone*',
      '*Twitch · Everyone*',
      '*Discord · Mods only*',
    ]);
  });

  it('has no page buttons when everything fits', () => {
    expect(card(5, 1).components).toEqual([]);
  });

  it('pages through the rest', () => {
    const first = card(12, 1);
    expect(first.embeds[0].fields).toHaveLength(5);
    expect(buttons(first)).toEqual([
      ['Previous', 'commands:0', true],
      ['Next', 'commands:2', false],
    ]);
    expect(buttons(card(12, 2))).toEqual([
      ['Previous', 'commands:1', false],
      ['Next', 'commands:3', false],
    ]);
    const last = card(12, 3);
    expect(last.embeds[0].fields.map(({ name }) => name)).toEqual([
      '!c11',
      '!c12',
    ]);
    expect(buttons(last)[1]).toEqual(['Next', 'commands:4', true]);
  });

  it('shows the last page when commands were turned off since', () => {
    expect(card(6, 9).embeds[0].fields[0].name).toBe('!c6');
  });

  it.each([
    ['commands:2', 2],
    ['commands:x', null],
    ['other:2', null],
  ])('reads the button %p', (id, page) => {
    expect(requestedPage(id)).toBe(page);
  });
});
