FROM debian:bookworm-slim

ARG MODEL_DOMAIN
ARG AUTH_DOMAIN=invalid.invalid
ARG SERVICE_DOMAIN=invalid.invalid
RUN apt-get update \
    && apt-get install -y --no-install-recommends squid ca-certificates \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

COPY proxy/squid.conf /etc/squid/squid.conf
RUN sed -i "s/@MODEL_DOMAIN@/${MODEL_DOMAIN}/g; s/@AUTH_DOMAIN@/${AUTH_DOMAIN}/g; s/@SERVICE_DOMAIN@/${SERVICE_DOMAIN}/g" /etc/squid/squid.conf \
    && chmod 0644 /etc/squid/squid.conf
USER proxy
EXPOSE 3128
ENTRYPOINT ["squid", "-N", "-f", "/etc/squid/squid.conf"]
