import { runCommand } from './commands';

describe('runCommand', () => {
  it('answers ping with pong', () => {
    expect(runCommand('ping')).toBe('🏓 Pong!');
  });

  it('has no answer for unknown commands', () => {
    expect(runCommand('nope')).toBeNull();
  });
});
