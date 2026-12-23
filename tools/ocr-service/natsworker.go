package main

import (
	"context"
	"encoding/json"
	"log"

	"github.com/nats-io/nats.go"

	"ocr-service/extractor"
	"ocr-service/store"
)

// extractSubject/workerQueueGroup/errorHeader form the wire contract with
// core/internal/ocr's NATS client — two separate Go modules, so these
// constants are duplicated on both sides rather than shared; keep them
// in sync by hand if either changes.
const (
	// versionSubject is core/internal/version's convention: "eerp.version.<name>".
	versionSubject   = "eerp.version.ocr-service"
	extractSubject   = "ocr.extract"
	workerQueueGroup = "ocr-workers"
	errorHeader      = "X-Extract-Error"
)

// runNATSWorker subscribes to extractSubject as one member of
// workerQueueGroup — N replicas of this service form a competing-consumer
// group for free, NATS load-balancing jobs across whichever are alive.
// Coexists with the HTTP server; both call the SAME extractor and
// store, so this is purely an additional front door. The worker fetches
// the object itself from S3 with its own env: no credentials ever
// travel in a NATS message.
func runNATSWorker(nc *nats.Conn, e extractor.Extractor, st store.Store, extractConfig extractConfig) (*nats.Subscription, error) {
	return nc.QueueSubscribe(extractSubject, workerQueueGroup, func(msg *nats.Msg) {
		var body extractRequestBody
		if err := json.Unmarshal(msg.Data, &body); err != nil {
			respondError(msg, "malformed request")
			return
		}
		if body.ObjectKey == "" {
			respondError(msg, "object_key is required")
			return
		}

		result, err := extract(context.Background(), e, st, extractConfig, body)
		if err != nil {
			log.Printf("nats extract failed for %s: %v", body.ObjectKey, err)
			respondError(msg, "extract failed")
			return
		}
		data, err := json.Marshal(result)
		if err != nil {
			log.Printf("nats encode extract result: %v", err)
			respondError(msg, "extract failed")
			return
		}
		if err := msg.Respond(data); err != nil {
			log.Printf("nats respond failed: %v", err)
		}
	})
}

// respondError replies with a header instead of a JSON body, and always
// exactly once per request — including fetch errors — so the caller can
// distinguish failure by header presence rather than waiting out a
// timeout on silence. The success reply is the JSON ExtractResult.
func respondError(msg *nats.Msg, message string) {
	reply := nats.NewMsg(msg.Reply)
	reply.Header.Set(errorHeader, message)
	if err := msg.RespondMsg(reply); err != nil {
		log.Printf("nats respond error failed: %v", err)
	}
}

// answerVersion replies to core's version probe (core/internal/version.NATSProbe).
// A plain subscription, not the queue group: whichever replica answers first
// wins, and every replica runs the same image.
func answerVersion(nc *nats.Conn) (*nats.Subscription, error) {
	return nc.Subscribe(versionSubject, func(msg *nats.Msg) {
		_ = msg.Respond([]byte(version))
	})
}
