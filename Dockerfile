FROM node:22-slim

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY src ./src
COPY public ./public

RUN addgroup --system swasthya && adduser --system --ingroup swasthya swasthya \
  && mkdir -p /app/data && chown -R swasthya:swasthya /app

USER swasthya

EXPOSE 8080

CMD ["node", "src/server.js"]
