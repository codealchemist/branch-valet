FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c

ARG MODEL_DOMAIN
ARG AUTH_DOMAIN=invalid.invalid
ARG SERVICE_DOMAIN=invalid.invalid
ARG EXTRA_DOMAINS=invalid.invalid
ARG LOCAL_HOST=invalid.invalid
ARG LOCAL_PORT=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends squid ca-certificates \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

COPY proxy/squid.conf /etc/squid/squid.conf
RUN sed -i "s/@MODEL_DOMAIN@/${MODEL_DOMAIN}/g; s/@AUTH_DOMAIN@/${AUTH_DOMAIN}/g; s/@SERVICE_DOMAIN@/${SERVICE_DOMAIN}/g; s/@EXTRA_DOMAINS@/${EXTRA_DOMAINS}/g; s/@LOCAL_HOST@/${LOCAL_HOST}/g; s/@LOCAL_PORT@/${LOCAL_PORT}/g" /etc/squid/squid.conf \
    && chmod 0644 /etc/squid/squid.conf
USER proxy
EXPOSE 3128
ENTRYPOINT ["squid", "-N", "-f", "/etc/squid/squid.conf"]
