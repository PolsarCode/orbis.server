import { IgdbQueue } from './igdb-queue';

describe('IGDB queue', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('starts at most four requests a second', async () => {
    const queue = new IgdbQueue();
    const work = jest.fn().mockResolvedValue(null);
    const all = Promise.all(Array.from({ length: 9 }, () => queue.run(work)));

    await jest.advanceTimersByTimeAsync(0);
    expect(work).toHaveBeenCalledTimes(4);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(work).toHaveBeenCalledTimes(4);
    await jest.advanceTimersByTimeAsync(100);
    expect(work).toHaveBeenCalledTimes(8);
    await jest.advanceTimersByTimeAsync(1_100);
    await all;
    expect(work).toHaveBeenCalledTimes(9);
  });

  it('keeps at most eight requests open', async () => {
    const queue = new IgdbQueue();
    const finish: (() => void)[] = [];
    const work = jest.fn(
      () => new Promise<void>((resolve) => finish.push(resolve)),
    );
    for (let index = 0; index < 10; index += 1) void queue.run(work);

    await jest.advanceTimersByTimeAsync(10_000);
    expect(work).toHaveBeenCalledTimes(8);

    finish[0]();
    await jest.advanceTimersByTimeAsync(0);
    expect(work).toHaveBeenCalledTimes(9);
  });

  it('frees its place when a request fails, and refuses an endless line', async () => {
    const queue = new IgdbQueue();
    await expect(
      queue.run(() => Promise.reject(new Error('Down'))),
    ).rejects.toThrow('Down');

    const work = jest.fn().mockResolvedValue(null);
    for (let index = 0; index < 63; index += 1) void queue.run(work);
    await expect(queue.run(work)).rejects.toThrow('Too many');
  });
});
