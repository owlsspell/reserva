import { Module } from '@nestjs/common';
import { OutboxRelayService } from './outbox-relay.service';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { ConfigModule } from '../../config/config.module';

@Module({
  imports: [DatabaseModule, ConfigModule],
  providers: [OutboxRelayService],
  exports: [OutboxRelayService],
})
export class OutboxModule {}
