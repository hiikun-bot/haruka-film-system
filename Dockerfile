FROM node:22-slim

WORKDIR /app

# 本番モードはここで固定する（Railway の変数名に不可視のタブが混入して NODE_ENV が効いていなかったため）。
# これでセッション cookie の Secure・SESSION_SECRET 必須チェック・localhost への戻り先禁止が本番で効く。
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev --prefer-offline --no-audit --fund=false

COPY . .

EXPOSE 3000

CMD ["node", "server.js"]
