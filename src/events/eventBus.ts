import { EventEmitter } from 'node:events';

export interface RealtimeMessage {
  event: string;
  data: Record<string, unknown>;
  timestamp: string;
}

/**
 * In-process PubSub EventBus backing the SSE realtime gateway and async worker wake-ups.
 * Replaceable with Redis Pub/Sub when scaling across multiple gateway nodes.
 */
export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  public publishOrder(orderId: string, event: string, data: Record<string, unknown>): void {
    const msg: RealtimeMessage = {
      event,
      data,
      timestamp: new Date().toISOString(),
    };
    this.emitter.emit(`order:${orderId}`, msg);
  }

  public subscribeOrder(orderId: string, handler: (msg: RealtimeMessage) => void): () => void {
    const channel = `order:${orderId}`;
    this.emitter.on(channel, handler);
    return () => {
      this.emitter.off(channel, handler);
    };
  }

  public publishRider(riderId: string, event: string, data: Record<string, unknown>): void {
    const msg: RealtimeMessage = {
      event,
      data,
      timestamp: new Date().toISOString(),
    };
    this.emitter.emit(`rider:${riderId}`, msg);
  }

  public subscribeRider(riderId: string, handler: (msg: RealtimeMessage) => void): () => void {
    const channel = `rider:${riderId}`;
    this.emitter.on(channel, handler);
    return () => {
      this.emitter.off(channel, handler);
    };
  }

  public nudgeDispatch(): void {
    this.emitter.emit('dispatch:nudge');
  }

  public onDispatchNudge(handler: () => void): () => void {
    this.emitter.on('dispatch:nudge', handler);
    return () => {
      this.emitter.off('dispatch:nudge', handler);
    };
  }
}
