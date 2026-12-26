FROM node:24.18.1-alpine3.23

WORKDIR /app
ENV NODE_ENV=production

COPY server/money.js server/money.js
COPY server/flutterwaveClient.js server/flutterwaveClient.js
COPY server/payoutGatewayAuth.js server/payoutGatewayAuth.js
COPY payout-gateway/package.json payout-gateway/package.json
COPY payout-gateway/server.js payout-gateway/server.js
COPY payout-gateway/journal.js payout-gateway/journal.js
COPY payout-gateway/backup-journal.js payout-gateway/backup-journal.js
COPY payout-gateway/entrypoint.sh payout-gateway/entrypoint.sh

RUN apk add --no-cache su-exec \
    && mkdir -p /data \
    && chown node:node /data \
    && chmod 0755 payout-gateway/entrypoint.sh

EXPOSE 8080
ENTRYPOINT ["payout-gateway/entrypoint.sh"]
CMD ["node", "payout-gateway/server.js"]
