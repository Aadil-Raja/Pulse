/** @odoo-module **/
import { ControlButtons } from "@point_of_sale/app/screens/product_screen/control_buttons/control_buttons";
import { patch } from "@web/core/utils/patch";
import { usePos } from "@point_of_sale/app/store/pos_hook";
import { useService } from "@web/core/utils/hooks";
import { LocationSummaryPopup } from "./LocationPopup";

patch(ControlButtons.prototype, {

    setup() {
        super.setup();
        this.pos = usePos();
        this.orm = useService("orm");
        this.dialog = useService("dialog");

    },
    async onClickLocation() {

        await this.dialog.add(LocationSummaryPopup, {
            title: 'Location Summary',
        });
    },

});
