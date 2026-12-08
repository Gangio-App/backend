FROM node:22-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY index.js ./
USER node
EXPOSE 2525
CMD ["node", "index.js"]
