FROM electronuserland/builder:wine
WORKDIR /srv/builder
RUN npm install --global electron-builder@26.18.0
COPY server.cjs server.test.cjs ./
RUN node --test server.test.cjs
ENV PORT=10000
EXPOSE 10000
CMD ["node","server.cjs"]
