import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { runLocked } from '../common/locked-job';
import { MINUTE } from '../common/throttle';
import { PrismaService } from '../prisma.service';
import { importGameCharts, replaceGameImages } from './game-import';

const RETRY_MS = 15 * MINUTE;
const IMPORT_LOCK = 727_012_057;

@Injectable()
export class GameImportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GameImportService.name);
  private timer?: NodeJS.Timeout;

  constructor(private prisma: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.run(), RETRY_MS);
    this.timer.unref();
    void this.run();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async run() {
    try {
      await runLocked(this.prisma, IMPORT_LOCK, RETRY_MS, async () => {
        await importGameCharts(this.prisma);
        const replaced = await replaceGameImages(this.prisma);
        if (replaced > 0) {
          this.logger.log(`Moved the images of ${replaced} games to IGDB`);
        }
      });
    } catch (error) {
      this.logger.warn(`Game import failed: ${(error as Error).message}`);
    }
  }
}
