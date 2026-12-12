import { computersApi, type ComputerInfo } from "./shell";
import { t } from "../../../shared/lang";

/**
 * The computer a panel names, by the id every paired computer knows it by;
 * the one its frame is on when it names none.
 */
export async function computerNamed(sharedId: unknown, frameComputerId: string): Promise<Pick<ComputerInfo, "id" | "name">> {
    const { computers } = await computersApi.list();
    const found = computers.find((computer) => (sharedId === undefined ? computer.id === frameComputerId : computer.sharedId === sharedId));
    if (!found) throw new Error(t("sharedComputer.notPaired"));
    return found;
}
