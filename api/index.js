'use strict';

const { buildApp } = require('../dist/app.js');

let ctxPromise = null;

async function getContext() {
  if (!ctxPromise) {
    ctxPromise = (async () => {
      const ctx = await buildApp({
        databasePath: process.env.DATABASE_PATH || '/tmp/tomato.sqlite',
      });
      ctx.startWorkers();
      await ctx.app.ready();
      return ctx;
    })().catch((err) => {
      ctxPromise = null;
      throw err;
    });
  }
  return ctxPromise;
}

module.exports = async function handler(req, res) {
  try {
    const ctx = await getContext();
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      res.once('finish', finish);
      res.once('close', finish);
      ctx.app.server.emit('request', req, res);
    });
  } catch (err) {
    console.error('Vercel handler failed:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    if (!res.writableEnded) {
      res.end(
        JSON.stringify({
          error: {
            code: 'INTERNAL_SERVER_ERROR',
            message: err instanceof Error ? err.message : String(err),
          },
        }),
      );
    }
  }
};
