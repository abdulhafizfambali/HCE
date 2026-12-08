import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ThinkingLevel } from '@google/genai';
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import { AGENT_ENGINEERING_TRAINING } from './agentTrainingKnowledge.ts';
import { formatToolLiveStatus } from './agentPlanning.ts';
import { generateWithModelFallback } from './geminiFailover.ts';
import { applyStagedChangesToVirtualMap } from './projectVerifier.ts';

describe('agentTrainingKnowledge, failover, replan & Firebase gate', () => {
  it('trains the agent on Gemini API keys, model fallback, divide-and-conquer replanning, Firebase rules agreement, and backend APIs', () => {
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('GEMINI_API_KEY'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('429'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('Divide-and-Conquer'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('replan_task'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('review_implementation_plan'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('iterate_plan_item'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('gemini-2.5-pro'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('gemini-flash-latest'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('gemini-3.8-flash'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('propose_firebase_setup'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('firestore.rules'));
    assert.ok(AGENT_ENGINEERING_TRAINING.includes('/api/'));
  });

  it('switches automatically to fallback model on 503 high demand and invokes onModelSwitch', async () => {
    const calledModels: string[] = [];
    const switches: Array<{ fromModelId: string; toModelId: string }> = [];

    const result = await generateWithModelFallback({
      generateContent: async (params: GenerateContentParameters) => {
        calledModels.push(String(params.model));
        if (params.model === 'gemini-4-hydrogen') {
          assert.equal(params.config?.thinkingConfig?.thinkingLevel, ThinkingLevel.XHIGH);
          throw Object.assign(new Error('Model is experiencing high demand (UNAVAILABLE)'), {
            status: 503,
          });
        }
        return { text: 'Fallback succeeded' } as unknown as GenerateContentResponse;
      },
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      systemInstruction: 'test',
      tools: undefined,
      reasoning: 'deep',
      mode: 'agent',
      backoffMs: 0,
      onModelSwitch: (info) => switches.push({ fromModelId: info.fromModelId, toModelId: info.toModelId }),
    });

    assert.deepEqual(calledModels, ['gemini-4-hydrogen', 'gemini-2.5-pro']);
    assert.equal(switches.length, 1);
    assert.equal(switches[0].fromModelId, 'gemini-4-hydrogen');
    assert.equal(switches[0].toModelId, 'gemini-2.5-pro');
    assert.equal(result.model.id, 'gemini-2.5-pro');
    assert.deepEqual(result.switchedFrom, ['gemini-4-hydrogen']);
  });

  it('materializes staged firebase_setup files in virtual workspace map and formats replan/firebase tool status', () => {
    const virtual = applyStagedChangesToVirtualMap(
      [],
      [
        {
          action: 'firebase_setup',
          path: 'school-app-prod',
          proposedContent: "rules_version = '2';",
          firebaseConfig: {
            firestoreRules: "rules_version = '2'; service cloud.firestore { match /{document=**} { allow read, write: if false; } }",
            blueprintJson: '{"entities":{}}',
            firebaseJson: '{"firestore":{"rules":"firestore.rules"}}',
            sdkInitPath: 'src/firebase.ts',
            sdkInitContent: 'export const ok = true;',
          },
        },
      ]
    );

    assert.ok(virtual.has('firestore.rules'));
    assert.ok(virtual.has('firebase-blueprint.json'));
    assert.ok(virtual.has('firebase.json'));
    assert.equal(virtual.get('src/firebase.ts'), 'export const ok = true;');
    assert.ok(
      formatToolLiveStatus('propose_firebase_setup', { project_id: 'school-app-prod' }).includes(
        'school-app-prod'
      )
    );
    assert.ok(
      formatToolLiveStatus('replan_task', { next_part_to_execute: 'Fix auth API' }).includes(
        'Fix auth API'
      )
    );
    assert.ok(
      formatToolLiveStatus('review_implementation_plan', {
        iteration: 3,
        prompt_coverage_audit: 'Check API error paths',
      }).includes('Pass 3/5')
    );
    assert.ok(
      formatToolLiveStatus('iterate_plan_item', {
        item_label: 'Auth Service',
        attempt_number: 4,
      }).includes('Loop 4/5')
    );
  });
});
