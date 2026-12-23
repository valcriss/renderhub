FROM node:26.13.0-alpine@sha256:8996bb5821d62a8fd9bb27c1cb07462f3fdce6e47d640c6a881ead0b064ce216

WORKDIR /app
COPY . .
RUN npm ci && npm exec -w @renderhub/server -- prisma generate && npm run build -w @renderhub/web && npm run typecheck \
  && node scripts/third-party-notices.mjs npm THIRD-PARTY-NOTICES.txt

EXPOSE 3000
CMD ["sh", "-c", "npm run migrate -w @renderhub/server && exec npm run start -w @renderhub/server"]
