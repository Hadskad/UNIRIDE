FROM node:24.18.1-alpine3.23

WORKDIR /app
ENV NODE_ENV=production

COPY server/flutterwaveClient.js server/flutterwaveClient.js
COPY server/payoutGatewayAuth.js server/payoutGatewayAuth.js
COPY payout-gateway/package.json payout-gateway/package.json
COPY payout-gateway/server.js payout-gateway/server.js

USER node
EXPOSE 8080
CMD ["node", "payout-gateway/server.js"]
