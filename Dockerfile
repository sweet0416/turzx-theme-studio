FROM nginx:alpine
ARG GIT_SHA=development
ARG BUILD_TIME=unknown
LABEL org.opencontainers.image.source="https://github.com/sweet0416/turzx-theme-studio" org.opencontainers.image.revision=$GIT_SHA org.opencontainers.image.created=$BUILD_TIME
COPY nginx.conf /etc/nginx/nginx.conf
COPY public/ /usr/share/nginx/html/
RUN printf '{"service":"turzx-theme-studio","git_sha":"%s","build_time":"%s","image":"turzx-theme-studio"}\n' "$GIT_SHA" "$BUILD_TIME" > /usr/share/nginx/html/version.json
USER nginx
EXPOSE 8080
ENTRYPOINT ["nginx","-g","daemon off;"]
