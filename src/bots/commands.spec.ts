import { typedCommand } from './commands';

describe('typedCommand', () => {
  it.each([
    ['!ping', 'ping'],
    ['  !PROFILE please', 'profile'],
    ['!commands', 'commands'],
    ['!nope', null],
    ['!shoutout', null],
    ['say !ping', null],
    ['ping', null],
  ])('reads %p as %p', (text, name) => {
    expect(typedCommand(text)).toBe(name);
  });
});
