FROM node:20-alpine

WORKDIR /app

# G3: copy the LOCKFILE too, and install from it.
#
# This said `COPY package.json ./` then `npm install --production`, so every build
# re-resolved all 20 dependencies from their ^ ranges. Worse than simply ignoring the
# lockfile: `COPY . .` below put package-lock.json INTO the image, where it looked like it
# was doing something while npm had already finished without it. The running tree had
# drifted three patch versions off the committed lockfile (body-parser 1.20.5 -> 1.20.9,
# dayjs 1.11.20 -> 1.11.23, express 4.22.2 -> 4.22.3) with nothing to notice.
#
# The practical consequence was that rolling back to a SHA tag did not restore the code
# that SHA was tested with, because the image for it may have been built from a different
# dependency tree.
#
# The committed lockfile was regenerated from the tree PRODUCTION WAS ACTUALLY RUNNING --
# verified top-level version by version against `npm ls` inside the live container -- so
# this pins what today's deploys and the 1,129 test assertions really exercised. No package
# changes version here; builds just stop drifting.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/data

EXPOSE 3200

ENV NODE_ENV=production
ENV PORT=3200

CMD ["node", "server.js"]
